using AnimeStudio;
using System.Text;
using System.Text.RegularExpressions;

namespace SrData;

// Prefab-local renderer overrides. The image array belongs to a controller,
// not to the shared film material. Keep the source order and the PPtr identity.
public static class Projection
{
    public record Image(string cab, long pathId);
    public record Key(float time, float value, float inSlope, float outSlope);
    public record Replacement(int index, Image image);
    public record Track(string node, string rendererId, float switchSpeed, Key[] curve,
        Image[] images, Replacement[] maleReplacements, int imageSetNum, string switchEvent,
        float progress, float timer, object beam);

    // Unity aligned strings and the serialized base fields of TAMonoPlugin.
    static int Count(BinaryReader r, int limit)
    {
        int n = r.ReadInt32();
        if (n < 0 || n > limit) throw new InvalidDataException("Invalid projector array length");
        return n;
    }
    static string Text(BinaryReader r)
    {
        int size = Count(r, 4096);
        var bytes = r.ReadBytes(size);
        if (bytes.Length != size) throw new EndOfStreamException();
        r.BaseStream.Position = (r.BaseStream.Position + 3) & ~3L;
        return Encoding.UTF8.GetString(bytes);
    }
    static float Number(BinaryReader r)
    {
        var value = r.ReadSingle();
        if (!float.IsFinite(value)) throw new InvalidDataException("Non-finite projection value");
        return value;
    }

    public static Track Read(MonoBehaviour control, Dictionary<long,string> renderers, MonoBehaviour light)
    {
        using var r = new BinaryReader(new MemoryStream(control.GetRawData()));
        r.BaseStream.Position = 28; // GameObject PPtr, enabled + alignment, script PPtr
        Text(r); // m_Name
        int dependencies = Count(r, 256);
        for (int i=0; i<dependencies; i++) Text(r);
        r.ReadInt32(); // TickMode
        Text(r); // TickLodTemplateName
        var speed = Number(r);
        var keys = new Key[Count(r, 1024)];
        for (int i=0; i<keys.Length; i++)
        {
            keys[i] = new Key(Number(r),Number(r),Number(r),Number(r));
            if (r.ReadInt32() != 0 || (i > 0 && keys[i].time <= keys[i-1].time))
                throw new InvalidDataException("Unsupported weighted or unordered projector curve");
            r.ReadSingle(); r.ReadSingle(); // unused weights
        }
        r.ReadInt32(); r.ReadInt32(); r.ReadInt32(); // pre/post infinity, rotation order
        Image ReadImage()
        {
            int fileId = r.ReadInt32();
            long id = r.ReadInt64();
            var refs = control.assetsFile.m_Externals;
            if (fileId <= 0 || fileId > refs.Count || id == 0)
                throw new InvalidDataException("Invalid projector texture PPtr");
            var cab = Regex.Match(refs[fileId-1].pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
            if (cab.Length != 32) throw new InvalidDataException("Missing projector texture CAB");
            return new Image(cab,id);
        }
        var images = new Image[Count(r,256)];
        for (int i=0; i<images.Length; i++) images[i] = ReadImage();
        var replacements = new Replacement[Count(r,images.Length)];
        for (int i=0; i<replacements.Length; i++)
            replacements[i] = new Replacement(Count(r,images.Length-1),ReadImage());
        int file = r.ReadInt32();
        long renderer = r.ReadInt64();
        int set = r.ReadInt32();
        string ev = Text(r);
        float progress = Number(r), timer = Number(r);
        if (file != 0 || !renderers.TryGetValue(renderer,out var node) ||
            r.BaseStream.Position != r.BaseStream.Length || keys.Length < 2 || images.Length == 0 ||
            speed <= 0 || set < 0)
            throw new InvalidDataException("Invalid projector renderer or control layout");
        return new Track(node,renderer.ToString(),speed,keys,images,replacements,set,ev,
            progress,timer,ReadBeam(light,renderers));
    }

    // Serialized flat-colour VLB layout. The geometry renderer has no mesh
    // PPtr. Its actual transform and the light's cone describe the volume.
    static object ReadBeam(MonoBehaviour light, Dictionary<long,string> renderers)
    {
        if (light == null || light.byteSize != 500 || light.m_Name.Length != 0) return null;
        var b = light.GetRawData();
        int I(int offset) => BitConverter.ToInt32(b,offset);
        float F(int offset) => BitConverter.ToSingle(b,offset);
        if (I(32)!=0 || I(40)!=0 || I(48)!=0 || I(300)!=0 || I(488)!=0 ||
            !renderers.TryGetValue(BitConverter.ToInt64(b,492),out var node)) return null;
        var color = new[] { F(72),F(76),F(80),F(84) };
        float angle = F(272), start = F(340), end = F(344);
        if (!color.All(float.IsFinite) || !(angle>0 && angle<180 && end>start) ||
            I(284) is < 3 or > 256 || I(288) is < 0 or > 256) return null;
        return new { node, color, alphaInside=F(256), alphaOutside=F(260), blend=I(264),
            angle, radius=F(276), sides=I(284), segments=I(288), cap=I(292)!=0,
            attenuation=I(332), start, end, depthBlend=F(348), fresnel=F(384) };
    }

    public static object Export(Track t, SrdIndex index, BundleLoader loader,
        Func<string,string> lookup, Func<byte[],string> store)
    {
        var refs = t.images.Concat(t.maleReplacements.Select(v=>v.image)).Distinct().ToArray();
        var bundles = refs.Select(p=>{
            string container = lookup(p.cab);
            if (container == null || !index.TryGet(container,out var block,out var offset))
                throw new InvalidDataException("Unresolved projection CAB-"+p.cab);
            return (block,offset);
        });
        var am = loader.Load(bundles.Distinct());
        try
        {
            var textures = refs.ToDictionary(p=>p,p=>{
                var tex = am.assetsFileList.Where(f=>f.fileName.Equals("CAB-"+p.cab,StringComparison.OrdinalIgnoreCase))
                    .SelectMany(f=>f.Objects).OfType<Texture2D>().Single(x=>x.m_PathID==p.pathId);
                return new { url="/srd/blob/"+store(Serializers.SerializeTexture(tex)),
                    name=tex.m_Name, pathId=p.pathId.ToString(), container=lookup(p.cab) };
            });
            return new { t.node,t.rendererId,t.switchSpeed,t.curve,t.imageSetNum,t.switchEvent,
                t.progress,t.timer,t.beam,images=t.images.Select(p=>textures[p]).ToArray(),
                maleReplacements=t.maleReplacements.Select(v=>new {v.index,image=textures[v.image]}).ToArray() };
        }
        finally { am.Clear(); }
    }
}
