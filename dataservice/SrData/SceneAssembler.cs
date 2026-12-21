using System.Text.Json;
using AnimeStudio;

namespace SrData;

// Assembles static scene pieces (world-space meshes) from game containers.
public class SceneAssembler
{
    readonly SrdIndex _index;
    readonly BundleLoader _loader;
    readonly Game _game;

    public SceneAssembler(SrdIndex index, BundleLoader loader, Game game)
    {
        _index = index; _loader = loader; _game = game;
    }

    // Loads one model container's bundle(s) and converts every mesh found.
    public ModelConverter ConvertModelContainer(List<(string block, long offset)> bundles, List<(string block, long offset)>? extraBundles = null)
    {
        if (extraBundles != null) bundles = bundles.Concat(extraBundles).Distinct().ToList();
        var am = _loader.Load(bundles);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        // pick the GameObject that owns the mesh renderers: walk up from first MeshRenderer
        var renderer = objects.OfType<MeshRenderer>().FirstOrDefault()
            ?? throw new InvalidDataException("no MeshRenderer in container");
        // find the root gameobject of the hierarchy
        if (!renderer.m_GameObject.TryGet(out var go)) throw new InvalidDataException("renderer gameobject missing");
        var transform = go.m_Transform;
        while (transform.m_Father.TryGet(out var father))
        {
            if (!father.m_GameObject.TryGet(out var parent)) break;
            go = parent;
            transform = father;
        }
        var options = new ModelConverter.Options
        {
            imageFormat = ImageFormat.Png,
            game = _game,
            collectAnimations = false,
            exportMaterials = true,
            materials = new HashSet<Material>(),
            uvs = Enumerable.Range(0, 8).ToDictionary(i => $"UV{i}", i => (true, 0)),
            texs = new Dictionary<string, int>(),
        };
        return new ModelConverter(go, options);
    }

    // Scene-wide material/texture collection: load material + texture bundles for the prefix set.
    public (Dictionary<string, Material> materials, Dictionary<string, Texture2D> textures) LoadMaterialData(IEnumerable<string> containerPrefixes)
    {
        var bundles = new List<(string block, long offset)>();
        foreach (var prefix in containerPrefixes)
            foreach (var e in _index.Prefix(prefix))
                bundles.Add((e.block, e.offset));
        if (bundles.Count == 0) return (new(), new());
        var am = _loader.Load(bundles.Distinct());
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        var materials = objects.OfType<Material>()
            .GroupBy(m => m.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var textures = objects.OfType<Texture2D>()
            .GroupBy(t => t.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        return (materials, textures);
    }

    // Batch assembly: load every bundle once into one shared AssetsManager so cross-file
    // references (mesh -> material -> texture) resolve. Returns the manager for reuse.
    public AssetsManager LoadShared(IEnumerable<(string block, long offset)> bundles)
    {
        return _loader.Load(bundles.Distinct());
    }

    // Convert a root GameObject already present in a shared AssetsManager.
    public ModelConverter ConvertInSharedManager(GameObject go)
    {
        var options = new ModelConverter.Options
        {
            imageFormat = ImageFormat.Png,
            game = _game,
            collectAnimations = false,
            exportMaterials = true,
            materials = new HashSet<Material>(),
            uvs = Enumerable.Range(0, 8).ToDictionary(i => $"UV{i}", i => (true, 0)),
            texs = new Dictionary<string, int>(),
        };
        return new ModelConverter(go, options);
    }

    // Find bundles for a single exact container path (may span multiple inner bundles).
    public List<(string block, long offset)> BundlesFor(string container)
    {
        var result = new List<(string, long)>();
        if (_index.TryGet(container, out var block, out var offset))
            result.Add((block, offset));
        return result;
    }
}
