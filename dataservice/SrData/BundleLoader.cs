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
