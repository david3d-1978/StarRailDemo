using System.Reflection;
using AnimeStudio;

namespace SrData;

// Seek-based bundle loader: opens a .block, jumps to inner bundle offsets, decrypts only those.
public sealed class BundleLoader
{
    static readonly BindingFlags Flags = BindingFlags.NonPublic | BindingFlags.Instance;
    static readonly MethodInfo LoadAt = typeof(AssetsManager).GetMethod("LoadGameBlockFile", Flags)!;
    static readonly MethodInfo ReadAssets = typeof(AssetsManager).GetMethod("ReadAssets", Flags)!;
    static readonly MethodInfo ProcessAssets = typeof(AssetsManager).GetMethod("ProcessAssets", Flags)!;

    readonly Game _game;
    readonly string _blocksDir;
    readonly string _fallbackDir;
    readonly Dictionary<string, string> _blockPaths = new(StringComparer.OrdinalIgnoreCase);

    public BundleLoader(Game game, string blocksDir, string fallbackDir)
    {
        _game = game; _blocksDir = blocksDir; _fallbackDir = fallbackDir;
    }

    string ResolveBlock(string hash)
    {
        if (_blockPaths.TryGetValue(hash, out var p)) return p;
        foreach (var dir in new[] { _blocksDir, _fallbackDir })
        {
            var cand = Path.Combine(dir, hash + ".block");
            if (File.Exists(cand)) { _blockPaths[hash] = cand; return cand; }
        }
        throw new FileNotFoundException("block not found: " + hash);
    }

    // Cubemap (Unity class 89) isn't in the Texture2D index. IBL and HLOD
    // bundles share blocks. Check both identifiers before reading any faces.
    public Dictionary<(string,long),object> ReflectionCubes(SrdIndex index, IEnumerable<string> chapters,
        IEnumerable<(string cab,long id)> requests, Func<byte[],string> store)
    {
        var missing = requests.ToHashSet();
        var result = new Dictionary<(string,long),object>();
        if (missing.Count == 0) return result;
        var blocks = chapters.Append("common").Distinct()
            .SelectMany(ch => new[]{"ibl/","iri_hlod/"}.SelectMany(dir => index.Prefix(LayoutPipeline.Dependencies(ch)+dir)))
            .Select(e => e.block).Distinct();
        foreach (var block in blocks)
        {
            var am = new AssetsManager { Game = _game, Silent = true };
            try
            {
                am.LoadFiles(new[] { ResolveBlock(block) },false);
                foreach (var file in am.assetsFileList)
                foreach (var record in file.m_Objects)
                {
                    var key = (file.fileName,record.m_PathID);
                    if (record.classID != 89 || !missing.Contains(key)) continue;
                    var texture = new Texture2D(new ObjectReader(file.reader,file,record,_game));
                    if (texture.m_TextureFormat != TextureFormat.BC6H || texture.m_Width != texture.m_Height) continue;
                    var bytes = Serializers.SerializeTexture(texture,6);
                    result[key] = new { type = "cubemap", url = "/srd/blob/"+store(bytes), name = texture.m_Name,
                        property = "_ReflectionCube", cab = file.fileName, pathId = record.m_PathID.ToString() };
                    missing.Remove(key);
                }
            }
            catch (Exception e) when (e is IOException or InvalidDataException)
            {
                // Optional probes can be absent from an installation. Keep
                // the renderer's own fallback colour and report missing refs.
            }
            finally { am.Clear(); }
            if (missing.Count == 0) break;
        }
        return result;
    }

    // An object map omits prefabs with no exported component types. Use the
    // indexed neighbours to locate their blocks, then read Unity's actual
    // container keys. Offsets are valid only for the block that supplied them.
    public Dictionary<string,(string block,long offset)> FindPrefabs(
        SrdIndex index, string directory, IEnumerable<string> paths, string module = null)
    {
        var missing = paths.Where(p => p.StartsWith(directory, StringComparison.Ordinal)
            && !index.TryGet(p, out _, out _)).ToHashSet(StringComparer.Ordinal);
        var result = new Dictionary<string,(string,long)>();
        var blocks = index.Prefix(directory)
            .Where(e => e.container.EndsWith(".prefab") && !e.container[directory.Length..].Contains('/'))
            .GroupBy(e => e.block).OrderByDescending(g => g.Count());
        foreach (var group in blocks)
        {
            if (module == null && missing.Count == 0) break;
            if (module != null && !group.Any(e => e.container.StartsWith(directory + module))) continue;
            var am = new AssetsManager { Game = _game, Silent = true };
            try
            {
                am.LoadFiles(new[] { ResolveBlock(group.Key) }, false);
                foreach (var file in am.assetsFileList)
                foreach (var bundle in file.Objects.OfType<AssetBundle>())
                foreach (var entry in bundle.m_Container)
                {
                    var key = entry.Key.ToLowerInvariant();
                    if (missing.Remove(key) || (module != null && key.StartsWith(directory + module)
                        && key.EndsWith(".prefab") && !index.TryGet(key, out _, out _)))
                        result.TryAdd(key,(group.Key,file.offset));
                }
            }
            catch (IOException) { /* Other installed blocks may still contain the prefab. */ }
            finally { am.Clear(); }
        }
        return result;
    }

    // Load one or more inner bundles (by offset) from possibly several blocks into one AssetsManager.
    // items: (blockHash, offset). Returns manager with objects parsed.
    public AssetsManager Load(IEnumerable<(string block, long offset)> items)
    {
        var am = new AssetsManager { Game = _game, Silent = true };
        foreach (var group in items.GroupBy(x => x.block, StringComparer.OrdinalIgnoreCase))
        {
            var path = ResolveBlock(group.Key);
            using var fs = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            foreach (var item in group.OrderBy(x => x.offset))
            {
                var os = new OffsetStream(fs, 0) { Offset = item.offset };
                var reader = new FileReader(Path.Combine(Path.GetDirectoryName(path)!, item.offset.ToString("X8")), os, true);
                LoadAt.Invoke(am, new object?[] { reader, path, item.offset, false });
            }
        }
        ReadAssets.Invoke(am, null);
        ProcessAssets.Invoke(am, null);
        return am;
    }
}
