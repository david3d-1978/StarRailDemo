namespace SrData;

// Common path for StageData and prefix previews. Scene-specific presentation
// (lighting, controls and moving lifts) does not participate in discovery.
public sealed class LayoutPipeline(SrdIndex index, BundleLoader loader, LayoutAssembler assembler,
    Action<string> ensureMap, Func<string,string> lookup, string fullMap)
{
    public const string Root = "assets/asbres/stages/originalrespos/";
    public readonly Dictionary<string, PrefabResolver.Result> prefabs = new();
    public readonly Dictionary<string, PrefabResolver.Result> distant = new();
    public readonly HashSet<string> shadowOnly = new();
    public readonly Dictionary<string,string> models = new();
    public readonly Dictionary<string,string> errors = new();
    public readonly Dictionary<string,string> missing = new();
    public readonly Dictionary<string,(string model,string meshPathId,string prefab)> colliders = new();
    public readonly HashSet<string> chapters = new();
    public static string Folder(string chapter) => Root + chapter + "/";
    public static string Dependencies(string chapter) => Folder(chapter) + "_dependencies/";
    public static string Interactive(string chapter) => Root + "interactiveprop/" + chapter + "/";

    public List<LayoutAssembler.Placement> Resolve(List<LayoutAssembler.Placement> placements,
        string chapter, string module)
    {
        var extras = new Dictionary<string,(string block,long offset)>();
        if (placements.Count == 0 && !string.IsNullOrEmpty(module))
        {
            var directory = Folder(chapter) + "prefab/";
            extras = loader.FindPrefabs(index,directory,[],module);
            placements = SceneCatalog.Module(index,directory,module,extras.Keys);
        }
        if (placements.Count == 0) return placements;

        // Distinct directories can contain prefabs with the same basename.
        // Keep the traditional short keys when they are unambiguous.
        foreach (var stem in placements.GroupBy(p => p.stem).ToList())
        {
            var paths = stem.GroupBy(p => p.assetPath.ToLowerInvariant()).ToArray();
            if (paths.Length > 1)
                foreach (var path in paths)
                    foreach (var p in path) p.stem = path.Key;
        }
        var groups = placements.GroupBy(p => p.stem).ToDictionary(g => g.Key,g => g.ToArray());
        chapters.Add(chapter);
        foreach (var group in groups.Values)
            chapters.Add(SceneCatalog.Chapter(null,group));
        foreach (var ch in chapters)
        {
            ensureMap(Dependencies(ch)+"material/");
            ensureMap(Dependencies(ch)+"model/");
            ensureMap(Interactive(ch));
        }
        ensureMap(Dependencies("common")+"material/scene_shadowcaster");
        // Only request lower-detail siblings of frequently repeated assets.
        // A sibling must resolve its own mesh and the same material slots.
        var lodPaths = new Dictionary<string,string>();
        if (placements.Count > 1200)
            foreach (var (key,group) in groups)
            {
                var path = group[0].assetPath.ToLowerInvariant();
                if (group.Length >= 4 && path.EndsWith("_lod0.prefab") && !path.Contains("collider"))
                    lodPaths[key] = path.Replace("_lod0.prefab","_lod2.prefab");
            }
        if (module == null)
        {
            var requested = groups.Values.Select(ps => "assets/asbres/" + ps[0].assetPath.ToLowerInvariant())
                .Concat(lodPaths.Values.Select(p => "assets/asbres/" + p));
            foreach (var dir in requested.GroupBy(p => p[..(p.LastIndexOf('/')+1)]))
                foreach (var pair in loader.FindPrefabs(index,dir.Key,dir)) extras.TryAdd(pair.Key,pair.Value);
        }

        var resolver = new PrefabResolver(index,loader,lookup,fullMap,extras,ensureMap);
        foreach (var (key, group) in groups)
        {
            var first = group[0];
            var path = "assets/asbres/" + first.assetPath.ToLowerInvariant();
            var stem = Path.GetFileNameWithoutExtension(path);
            var ch = SceneCatalog.Chapter(null,group);
            var fallback = assembler.ResolveModelContainer(stem,ch);
            try
            {
                if (stem.EndsWith("_sc") && fallback != null)
                {
                    shadowOnly.Add(key);
                    models[key] = fallback;
                }
                else if (stem.Contains("collider"))
                {
                    var mesh = resolver.ColliderMesh(path);
                    colliders[key] = (mesh.model,mesh.meshPathId,path);
                    models[key] = mesh.model;
                }
                else prefabs[key] = resolver.Resolve(stem,group);
            }
            catch (Exception ex)
            {
                if (fallback == null) missing[key] = ex.Message;
                else
                {
                    models[key] = fallback;
                    if (!stem.Contains("collider")) errors[key] = ex.Message;
                }
            }
        }
        foreach (var (key,path) in lodPaths)
        {
            if (!prefabs.TryGetValue(key,out var original) || original.mats == null ||
                original.bytes.Length * (long)groups[key].Length < 1_000_000) continue;
            var stem = Path.GetFileNameWithoutExtension(path);
            if (!extras.ContainsKey("assets/asbres/"+path) && !index.TryGet("assets/asbres/"+path,out _,out _)) continue;
            try
            {
                var lower = resolver.Resolve(stem,[new LayoutAssembler.Placement { assetPath=path, stem=stem }]);
                if (lower.mats != null && lower.mats.SequenceEqual(original.mats) && lower.bytes.Length < original.bytes.Length)
                    distant[key] = lower;
            }
            catch (InvalidDataException) { /* optional LOD, retain the verified original */ }
            catch (InvalidOperationException) { /* incompatible node hierarchy */ }
        }
        return placements;
    }

    // Sharing a mesh is safe even at different transforms. The client only
    // skips the second BVH when the role and world transforms also agree.
    public void LinkColliders(Dictionary<string,object> assets, Dictionary<string,string> blobs,
        Dictionary<string,object> evidence)
    {
        var primary = new Dictionary<(string,string,string),string>();
        foreach (var (key, c) in colliders.OrderBy(kv=>kv.Key.Length))
        {
            if (!blobs.TryGetValue(c.model, out var mesh)) continue;
            var role = key.Contains("camera") ? "camera" : key.Contains("airwall") ? "airwall" : "solid";
            var id = (c.model,c.meshPathId,role);
            var sharedCollider = primary.GetValueOrDefault(id);
            primary.TryAdd(id,key);
            assets[key] = new { mesh,container=c.model,sharedCollider };
            evidence[key] = new { c.prefab,c.meshPathId,c.model,sharedCollider };
        }
    }
}
