using AnimeStudio;
using System.Text.RegularExpressions;
using V = System.Numerics.Vector3;
using Q = System.Numerics.Quaternion;

namespace SrData;

// A prefab may be a group of differently transformed renderers, each with its own slot order.
public sealed class PrefabResolver(SrdIndex index, BundleLoader loader, Func<string,string> lookup, string fullMap,
    IReadOnlyDictionary<string,(string block,long offset)> companions, Action<string> ensureMap)
{
    const string Chapter = "assets/asbres/stages/originalrespos/chapter01/";
    const string Rock = "chap01_arch_under_rock_19_lod0";
    const string Whistle = "chap01_prop_bridgewhistle_01a_lod0";
    record Binding(string node, string model, bool fullMap, string mesh, string meshPathId, List<string> slots);
    public record Result(string container, string source, byte[] bytes, List<string> materials, List<string> mats, object evidence)
    {
        public List<Projection.Track> projections { get; } = new();
        public string projectionError { get; set; }
    }

    static bool Proxy(string name) => name.EndsWith("_SC",StringComparison.OrdinalIgnoreCase)
        || name.EndsWith("_AO",StringComparison.OrdinalIgnoreCase)
        || name.EndsWith("_AODecal",StringComparison.OrdinalIgnoreCase);

    // Imported GameObjects expose the components, but not m_IsActive.
    // Verify the serialized layout (component PPtrs, layer, aligned name,
    // tag and bool) before reading the final byte.
    internal static bool Active(GameObject go)
    {
        var bytes = go.GetRawData();
        int name = 8+12*go.m_Components.Count();
        if (name+4 > bytes.Length) return true;
        int end = (name+4+BitConverter.ToInt32(bytes,name)+3)&~3;
        return end+3 != bytes.Length || bytes[^1] != 0;
    }

    public Result Resolve(string stem, LayoutAssembler.Placement[] placements)
    {
        var requested = "assets/asbres/" + placements[0].assetPath.ToLowerInvariant();
        var path = requested;
        var source = "prefab";
        bool fromBundle = companions.TryGetValue(path, out var location);
        var (block,offset) = location;
        if (!fromBundle && !index.TryGet(path, out block, out offset))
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
        var omittedEffects = new HashSet<string>();
        var inactiveEffects = new HashSet<string>();
        var extendedSlots = new HashSet<string>();
        // These FX are external renderers in the prefab, with dependencies
        // outside the chapter. Resolve their CABs before classifying omissions.
        if (prefabFile.Objects.OfType<GameObject>().Any(g => g.m_MeshFilter != null &&
            Regex.IsMatch(g.m_Name,"^(water_|wave)",RegexOptions.IgnoreCase)))
        {
            ensureMap("assets/asbres/effects/eff_model/common/sphere/");
            ensureMap("assets/asbres/effects/eff_material/trail/");
        }
        foreach (var filter in prefabFile.Objects.OfType<MeshFilter>())
        {
            if (filter.m_GameObject.TryGet(out var owner) && Proxy(owner.m_Name)) continue;
            var ptr = filter.m_Mesh;
            if (ptr.m_FileID == 0 || recovered.ContainsKey(ptr.m_FileID)) continue;
            var hash = Regex.Match(refs[ptr.m_FileID-1].pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
            if (lookup(hash) != null) continue;
            if (owner != null && Regex.IsMatch(owner.m_Name,"^(water_|wave)",RegexOptions.IgnoreCase))
            {
                omittedEffects.Add(owner.m_Name);
                continue;
            }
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
        var renderers = new List<Binding>();
        var slotsByPath = new Dictionary<string,string[]>();
        var rendererPaths = new Dictionary<long,string>();
        var controls = new List<MonoBehaviour>();
        var beams = new List<MonoBehaviour>();
        float? error = null;
        bool rockFallback = stem == Rock && source == "bounds";
        void Visit(GameObject go, string node)
        {
            if (Regex.IsMatch(go.m_Name,"^(water_|wave)",RegexOptions.IgnoreCase) && !Active(go))
            {
                if (go.m_MeshRenderer != null) inactiveEffects.Add(node);
                return;
            }
            if (go.m_MeshRenderer != null) rendererPaths[go.m_MeshRenderer.m_PathID] = node;
            foreach (var p in go.m_Components)
            {
                if (!p.TryGet<MonoBehaviour>(out var mb) || mb.m_Enabled == 0 || !mb.m_Script.TryGet(out var script)) continue;
                if (script.m_ClassName == "MonoEffectProjectorImageControl") controls.Add(mb);
                if (script.m_ClassName == "VolumetricLightBeam") beams.Add(mb);
            }
            var refsForNode = go.m_MeshRenderer?.m_Materials ?? go.m_SkinnedMeshRenderer?.m_Materials;
            if (!Proxy(node) && refsForNode != null && Regex.IsMatch(go.m_Name,"^(water_|wave)",RegexOptions.IgnoreCase) &&
                refsForNode.Any(p => p.m_FileID > 0 && lookup(Regex.Match(refs[p.m_FileID-1].pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value) == null))
                omittedEffects.Add(go.m_Name);
            if (omittedEffects.Contains(go.m_Name)) return;
            var shadowOnly = !Proxy(node) && refsForNode is { Count: > 0 } && refsForNode.All(p =>
                Path.GetFileName(Reference(p.m_FileID)).Contains("shadowcaster",StringComparison.OrdinalIgnoreCase));
            if (refsForNode != null && !Proxy(node) && !shadowOnly && refsForNode.Any(p => p.m_PathID != 0))
            {
                var ptr = go.m_SkinnedMeshRenderer != null ? go.m_SkinnedMeshRenderer.m_Mesh : go.m_MeshFilter.m_Mesh;
                var model = Reference(ptr.m_FileID);
                if (!ptr.TryGet(out var mesh)) throw new InvalidDataException($"Missing mesh {ptr.m_PathID} in {model}");
                if (source == "bounds")
                {
                    if (go != root) throw new InvalidDataException("Alias needs a single root mesh");
                    error = BoundsError(mesh,placements);
                    if (error > .005f) throw new InvalidDataException($"Alias bounds differ by {error:F5} m");
                }
                var slots = new List<string>();
                foreach (var mat in refsForNode)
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
                renderers.Add(new Binding(node, model, recovered.ContainsKey(ptr.m_FileID), mesh.m_Name, ptr.m_PathID.ToString(), slots));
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
        conv.MeshList.RemoveAll(m => !slotsByPath.ContainsKey(m.Path));
        if (renderers.Count == 0 || conv.MeshList.Count != renderers.Count)
            throw new InvalidDataException("Incomplete renderer group");
        foreach (var m in conv.MeshList)
        {
            if (!slotsByPath.TryGetValue(m.Path, out var slots) || slots.Length == 0 || m.SubmeshList.Count == 0)
                throw new InvalidDataException("Slot mismatch at " + m.Path);
            if (slots.Length < m.SubmeshList.Count) extendedSlots.Add(m.Path);
            for (int i=0; i<m.SubmeshList.Count; i++) m.SubmeshList[i].Material = slots[Math.Min(i,slots.Length-1)];
        }
        // StagePrefabInfo has the entire root TRS. Keep child transforms intact.
        conv.RootFrame.LocalPosition = Vector3.Zero;
        conv.RootFrame.LocalRotation = new Quaternion(0,0,0,1);
        conv.RootFrame.LocalScale = Vector3.One;
        // Retain the existing single-renderer evidence fields for mine boxes.
        var single = renderers.Count == 1 ? renderers[0] : null;
        var bytes = Serializers.SerializeModel(conv, placements.Any(p => !string.IsNullOrEmpty(p.terrainTexPath)), slotsByPath);
        var result = new Result(path, source, bytes, materials, single?.slots,
            new { requested, resolved = path, source, fromBundle, maxBoundsError = error, omittedEffects, inactiveEffects, extendedSlots,
                prefab = path, node = single?.node, meshPathId = single?.meshPathId, slots = single?.slots,
                materialSource = rockFallback ? "family" : "renderer", renderers });
        foreach (var control in controls)
        {
            try
            {
                var track = Projection.Read(control,rendererPaths,
                    controls.Count == 1 && beams.Count == 1 ? beams[0] : null);
                if (!slotsByPath.ContainsKey(track.node)) throw new InvalidDataException("Missing projected image mesh");
                result.projections.Add(track);
            }
            catch (Exception ex) when (ex is InvalidDataException or EndOfStreamException)
            {
                // An unsupported control must not discard the static prefab.
                result.projectionError = ex.Message;
            }
        }
        return result;
    }

    // A physics-only prefab has no MeshRenderer. Accept a shared collider
    // only if the named prefab's preload list resolves to one actual Mesh.
    public (string model,string meshPathId) ColliderMesh(string path)
    {
        if (!companions.TryGetValue(path, out var loc) && !index.TryGet(path, out loc.block, out loc.offset))
            throw new InvalidDataException("Collider prefab unavailable");
        var pre = loader.Load(new[] { loc });
        var bundle = pre.assetsFileList.SelectMany(f => f.Objects).OfType<AssetBundle>()
            .Single(b => b.m_Container.Any(c => c.Key == path));
        var info = bundle.m_Container.Single(c => c.Key == path).Value;
        var ptr = bundle.m_PreloadTable.Skip(info.preloadIndex).Take(info.preloadSize)
            .Single(p => p.m_FileID > 0);
        var ext = bundle.assetsFile.m_Externals[ptr.m_FileID-1];
        var model = lookup(Regex.Match(ext.pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value);
        if (model == null || !index.TryGet(model, out var block, out var offset))
            throw new InvalidDataException("Collider mesh unavailable");
        var combined = loader.Load(new[] { loc, (block,offset) });
        var loaded = combined.assetsFileList.Single(f => f.fileName == bundle.assetsFile.fileName)
            .Objects.OfType<AssetBundle>().Single(b => b.m_PathID == bundle.m_PathID);
        var meshRef = loaded.m_PreloadTable.Single(p => p.m_FileID == ptr.m_FileID && p.m_PathID == ptr.m_PathID);
        if (!meshRef.TryGet<Mesh>(out var mesh)) throw new InvalidDataException("Invalid collider mesh reference");
        return (model, mesh.m_PathID.ToString());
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
