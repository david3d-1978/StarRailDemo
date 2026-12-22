using AnimeStudio;
using V = System.Numerics.Vector3;
using Q = System.Numerics.Quaternion;
using M = System.Numerics.Matrix4x4;

namespace SrData;

// EnvironmentData prefabs carry their own Unity Light records (class 108).
// The model importer skips this class. Read the fixed prefix of the verified
// serialized layout, preserving the parent transform and StageData root pose.
internal static class StageLights
{
    public static List<object> Load(SrdIndex index, BundleLoader loader, string[] blocks, string stage)
    {
        var lights = new List<object>();
        foreach (var p in LayoutAssembler.ParseStage(blocks,stage,"EnvironmentDataInfoList"))
        {
            var path = "assets/asbres/" + p.assetPath.ToLowerInvariant();
            var phase = path.EndsWith("_day_environmentdata.prefab") ? "day" :
                path.EndsWith("_night_environmentdata.prefab") ? "night" : null;
            if (phase == null || !index.TryGet(path,out var block,out var offset)) continue;
            var manager = loader.Load(new[] { (block,offset) });
            try
            {
                var root = manager.assetsFileList.SelectMany(f => f.Objects).OfType<GameObject>()
                    .FirstOrDefault(g => g.m_Name.Equals(p.stem,StringComparison.OrdinalIgnoreCase)
                        && g.m_Transform?.m_Father.m_PathID == 0);
                if (root == null) continue;
                var file = root.assetsFile;
                var records = file.m_Objects.Where(o => o.classID == 108 && o.byteSize == 552)
                    .ToDictionary(o => o.m_PathID);
                const float rad = MathF.PI/180;
                var pose = M.CreateScale(p.sx,p.sy,p.sz) * M.CreateFromYawPitchRoll(p.rotY*rad,p.rotX*rad,p.rotZ*rad)
                    * M.CreateTranslation(p.px,p.py,p.pz);
                Visit(root,pose);
                void Visit(GameObject node, M world)
                {
                    // The fallback branch duplicates the high quality fixtures.
                    if (!PrefabResolver.Active(node) || node.m_Name.StartsWith("FallbackLights",StringComparison.OrdinalIgnoreCase)) return;
                    var tr = node.m_Transform;
                    if (node != root)
                    {
                        var s = tr.m_LocalScale; var r = tr.m_LocalRotation; var t = tr.m_LocalPosition;
                        world = M.CreateScale(s.X,s.Y,s.Z) * M.CreateFromQuaternion(new Q(r.X,r.Y,r.Z,r.W))
                            * M.CreateTranslation(t.X,t.Y,t.Z) * world;
                    }
                    foreach (var c in node.m_Components)
                    {
                        if (!records.TryGetValue(c.m_PathID,out var info)) continue;
                        file.reader.Position = info.byteStart;
                        var data = file.reader.ReadBytes(56);
                        var type = BitConverter.ToInt32(data,16);
                        if (data[12] != 1 || type is not (0 or 2)) continue;
                        float F(int i) => BitConverter.ToSingle(data,i);
                        var intensity = F(40); var range = F(44);
                        if (!(range > 0 && intensity > 0)) continue;
                        var pos = world.Translation;
                        var dir = V.Normalize(V.TransformNormal(V.UnitZ,world));
                        lights.Add(new { phase, path, node = node.m_Name, id = c.m_PathID.ToString(),
                            pos = new[]{pos.X,pos.Y,pos.Z}, color = new[]{F(24),F(28),F(32)}, intensity, range,
                            direction = type == 0 ? new[]{dir.X,dir.Y,dir.Z} : null,
                            angle = F(48), innerAngle = F(52) });
                    }
                    foreach (var child in tr.m_Children)
                        if (child.TryGet(out var t) && t.m_GameObject.TryGet(out var next)) Visit(next,world);
                }
            }
            finally { manager.Clear(); }
        }
        return lights;
    }
}
