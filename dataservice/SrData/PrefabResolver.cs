using AnimeStudio;
using System.Text.RegularExpressions;
using V = System.Numerics.Vector3;
using Q = System.Numerics.Quaternion;

namespace SrData;

// Only invoked for placements with no directly resolvable FBX. A prefab may be
// a group of differently transformed renderers, each with its own slot order.
public sealed class PrefabResolver(SrdIndex index, BundleLoader loader, Func<string,string> lookup, string fullMap)
{
    const string Chapter = "assets/asbres/stages/originalrespos/chapter01/";
    const string Rock = "chap01_arch_under_rock_19_lod0";
    const string Whistle = "chap01_prop_bridgewhistle_01a_lod0";
    public record Result(string container, string source, byte[] bytes, List<string> materials, object evidence);

    public Result Resolve(string stem, LayoutAssembler.Placement[] placements)
    {
        var requested = "assets/asbres/" + placements[0].assetPath.ToLowerInvariant();
        var path = requested;
        var source = "prefab";
        if (!index.TryGet(path, out var block, out var offset))
        {
            // These names differ across the layout and local resource versions.
            // Require a full world-bounds match at *every* placement before reuse.
            source = "bounds";
            path = stem switch
            {
                Rock => Chapter + "_dependencies/model/chap01_arch_under_rock_09_lod0.fbx",
                Whistle => Chapter + "prefab/chap01_prop_bridgewhistle_01_lod0.prefab",
                _ => null
            };
            if (path == null || !index.TryGet(path, out block, out offset))
                throw new InvalidDataException("No indexed prefab or FBX");
        }
        var rootName = Path.GetFileNameWithoutExtension(path);
        GameObject Root(AssetsManager manager, string file = null) => manager.assetsFileList
            .Where(f => file == null || f.fileName == file).SelectMany(f => f.Objects)
            .OfType<GameObject>().Single(g => g.m_Name.Equals(rootName, StringComparison.OrdinalIgnoreCase)
                && g.m_Transform?.m_Father.m_PathID == 0);

        var items = new HashSet<(string, long)> { (block, offset) };
        var pre = loader.Load(items);
        var prefabFile = Root(pre).assetsFile;
        var refs = prefabFile.m_Externals;
        var recovered = new Dictionary<int,string>();
        foreach (var filter in prefabFile.Objects.OfType<MeshFilter>())
        {
            var ptr = filter.m_Mesh;
            if (ptr.m_FileID == 0 || recovered.ContainsKey(ptr.m_FileID)) continue;
            var hash = Regex.Match(refs[ptr.m_FileID-1].pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
            if (lookup(hash) != null) continue;
            var hit = FullMapLookup.FindMesh(fullMap, ptr.m_PathID, hash, loader);
            if (hit == null) throw new InvalidDataException($"Missing CAB-{hash} mesh {ptr.m_PathID}");
            items.Add((hit.block,hit.offset));
            recovered.Add(ptr.m_FileID,hit.container);
        }
        string Reference(int fileId)
        {
            if (fileId == 0) return path;
            if (recovered.TryGetValue(fileId, out var external)) return external;
            var cab = Regex.Match(refs[fileId-1].pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
            return lookup(cab) ?? throw new InvalidDataException("Unmapped CAB-" + cab);
        }
        foreach (var ext in refs)
        {
            var hash = Regex.Match(ext.pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
            var c = lookup(hash);
            if (c != null && (c.EndsWith(".mat") || c.EndsWith(".fbx") || c.EndsWith(".asset"))
                && index.TryGet(c, out var b, out var o)) items.Add((b,o));
        }
        var am = items.Count == 1 ? pre : loader.Load(items);
        var root = Root(am, prefabFile.fileName);
        var materials = new List<string>();
        var renderers = new List<object>();
        var slotsByPath = new Dictionary<string,string[]>();
        float? error = null;
        bool rockFallback = stem == Rock && source == "bounds";
        void Visit(GameObject go, string node)
        {
            if (go.m_MeshRenderer != null && !node.EndsWith("_SC",StringComparison.OrdinalIgnoreCase))
            {
                var ptr = go.m_MeshFilter.m_Mesh;
                var model = Reference(ptr.m_FileID);
                if (!ptr.TryGet(out var mesh)) throw new InvalidDataException($"Missing mesh {ptr.m_PathID} in {model}");
                if (source == "bounds")
                {
                    if (go != root) throw new InvalidDataException("Alias needs a single root mesh");
                    error = BoundsError(mesh,placements);
                    if (error > .005f) throw new InvalidDataException($"Alias bounds differ by {error:F5} m");
                }
                var slots = new List<string>();
                foreach (var mat in go.m_MeshRenderer.m_Materials)
                {
                    if (rockFallback)
                    {
                        // No renderer binding on the standalone FBX. Use the
                        // chapter's rock atlas, never report it as a PPtr hit.
                        materials.Add(Chapter + "_dependencies/material/chap01_arch_under_rock_01.mat");
                        slots.Add("Chap01_Arch_Under_Rock_01");
                        continue;
                    }
                    var mc = Reference(mat.m_FileID);
                    if (!mat.TryGet<Material>(out var m)) throw new InvalidDataException($"Missing material {mat.m_PathID} in {mc}");
                    slots.Add(m.m_Name);
                    materials.Add(mc);
                }
                slotsByPath.Add(node, slots.ToArray());
                renderers.Add(new { node, model, fullMap = recovered.ContainsKey(ptr.m_FileID), mesh = mesh.m_Name, meshPathId = ptr.m_PathID.ToString(), slots });
            }
            foreach (var child in go.m_Transform.m_Children)
            {
                if (!child.TryGet(out var t) || !t.m_GameObject.TryGet(out var next))
                    throw new InvalidDataException("Incomplete child transform");
                Visit(next, node + "/" + next.m_Name);
            }
        }
        Visit(root,root.m_Name);
        var conv = new ModelConverter(root, new ModelConverter.Options {
            imageFormat = ImageFormat.Png, game = am.Game, collectAnimations = false,
            exportMaterials = true, materials = new HashSet<Material>(),
            uvs = Enumerable.Range(0, 8).ToDictionary(i => $"UV{i}", i => (true, 0)),
            texs = new Dictionary<string,int>()
        });
        conv.MeshList.RemoveAll(m => m.Path.EndsWith("_SC",StringComparison.OrdinalIgnoreCase));
        if (renderers.Count == 0 || conv.MeshList.Count != renderers.Count)
            throw new InvalidDataException("Incomplete renderer group");
        foreach (var m in conv.MeshList)
        {
            if (!slotsByPath.TryGetValue(m.Path, out var slots) || slots.Length == 0 ||
                (slots.Length != 1 && slots.Length != m.SubmeshList.Count))
                throw new InvalidDataException("Slot mismatch at " + m.Path);
            // A single shared display finish covers both submeshes.
            for (int i=0; i<m.SubmeshList.Count; i++) m.SubmeshList[i].Material = slots[slots.Length == 1 ? 0 : i];
        }
        // StagePrefabInfo has the entire root TRS. Keep child transforms intact.
        conv.RootFrame.LocalPosition = Vector3.Zero;
        conv.RootFrame.LocalRotation = new Quaternion(0,0,0,1);
        conv.RootFrame.LocalScale = Vector3.One;
        return new Result(path, source, Serializers.SerializeModel(conv), materials,
            new { requested, resolved = path, source, maxBoundsError = error,
                materialSource = rockFallback ? "family" : "renderer", renderers });
    }

    static float BoundsError(Mesh mesh, LayoutAssembler.Placement[] placements)
    {
        var low = new V(float.PositiveInfinity);
        var high = new V(float.NegativeInfinity);
        var v = mesh.m_Vertices;
        for (int i=0; i<v.Length; i+=3)
        {
            var p = new V(v[i],v[i+1],v[i+2]);
            low = V.Min(low,p);
            high = V.Max(high,p);
        }
        const float rad = MathF.PI/180;
        float worst = 0;
        foreach (var p in placements)
        {
            if (p.bounds == null) throw new InvalidDataException("No layout bounds");
            var q = Q.CreateFromYawPitchRoll(p.rotY*rad,p.rotX*rad,p.rotZ*rad);
            var scale = new V(p.sx,p.sy,p.sz);
            var center = new V(p.px,p.py,p.pz) + V.Transform((high+low)*.5f*scale,q);
            var size = (high-low)*scale;
            var world = V.Abs(V.Transform(V.UnitX*size.X,q)) + V.Abs(V.Transform(V.UnitY*size.Y,q))
                      + V.Abs(V.Transform(V.UnitZ*size.Z,q));
            var actual = new[] { center.X,center.Y,center.Z,world.X,world.Y,world.Z };
            for (int i=0; i<6; i++) worst = Math.Max(worst,Math.Abs(actual[i]-p.bounds[i]));
        }
        return float.IsFinite(worst) ? worst : float.PositiveInfinity;
    }
}
