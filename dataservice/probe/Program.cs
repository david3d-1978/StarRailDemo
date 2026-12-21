using System.Diagnostics;
using System.Reflection;
using AnimeStudio;

// Measures the cost of each stage of a direct read: open block, seek one inner bundle,
// decrypt+decompress, parse serialized objects, decode textures.
var game = GameManager.GetGame("SR");
var flags = BindingFlags.NonPublic | BindingFlags.Instance;
var loadAt = typeof(AssetsManager).GetMethod("LoadGameBlockFile", flags);
var readAssets = typeof(AssetsManager).GetMethod("ReadAssets", flags);
var processAssets = typeof(AssetsManager).GetMethod("ProcessAssets", flags);

AssetsManager Seek(string block, IEnumerable<long> offsets, out double ioMs, out double parseMs)
{
    var am = new AssetsManager { Game = game, Silent = true };
    var sw = Stopwatch.StartNew();
    using var fs = File.Open(block, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
    foreach (var off in offsets)
    {
        var os = new OffsetStream(fs, 0) { Offset = off };
        var reader = new FileReader(Path.Combine(Path.GetDirectoryName(block), off.ToString("X8")), os, true);
        loadAt.Invoke(am, new object[] { reader, block, off, false });
    }
    ioMs = sw.Elapsed.TotalMilliseconds; sw.Restart();
    readAssets.Invoke(am, null);
    processAssets.Invoke(am, null);
    parseMs = sw.Elapsed.TotalMilliseconds;
    return am;
}

if (args[0] == "multi")
{
    // multi <block>|<o,o,..> ... : first item pays one-time init, later items show cold-disk cost
    foreach (var spec in args.Skip(1))
    {
        var parts = spec.Split('|');
        var sw0 = Stopwatch.StartNew();
        var am = Seek(parts[0], parts[1].Split(',').Select(long.Parse), out var io, out var parse);
        Console.WriteLine($"{Path.GetFileName(parts[0])}: bundles={parts[1].Split(',').Length} load+decrypt={io:F1} ms parse={parse:F1} ms objects={am.assetsFileList.Sum(f => f.Objects.Count)} total={sw0.Elapsed.TotalMilliseconds:F0} ms");
    }
    return;
}
if (args[0] == "full")
{
    var sw = Stopwatch.StartNew();
    var am = new AssetsManager { Game = game, Silent = true };
    am.LoadFiles(args[1]);
    Console.WriteLine($"full block: {sw.Elapsed.TotalMilliseconds:F0} ms, bundles={am.assetsFileList.Count}, objects={am.assetsFileList.Sum(f => f.Objects.Count)}");
    return;
}

// seek <block> <offset,offset,...> : repeated twice to separate JIT/cold-disk from steady state
var block = args[1];
var offs = args[2].Split(',').Select(long.Parse).ToArray();
for (int round = 0; round < 2; round++)
{
    var am = Seek(block, offs, out var io, out var parse);
    var objs = am.assetsFileList.SelectMany(f => f.Objects).ToList();
    Console.WriteLine($"round {round}: bundles={offs.Length} load+decrypt={io:F1} ms parse={parse:F1} ms objects={objs.Count}");
    foreach (var t in objs.OfType<Texture2D>())
    {
        var sw = Stopwatch.StartNew();
        var raw = t.image_data.GetData();
        var get = sw.Elapsed.TotalMilliseconds; sw.Restart();
        using var bmp = t.ConvertToImage(true);
        var dec = sw.Elapsed.TotalMilliseconds;
        if (round == 1) Console.WriteLine($"  tex {t.m_Name} {t.m_TextureFormat} {t.m_Width}x{t.m_Height} raw={raw.Length / 1024}KB read={get:F1}ms decodeRGBA={dec:F1}ms stream={t.m_StreamData?.path}");
    }
    foreach (var m in objs.OfType<Mesh>())
        if (round == 1) Console.WriteLine($"  mesh {m.m_Name} verts={m.m_VertexCount} submeshes={m.m_SubMeshes.Count} indices={m.m_Indices.Count}");
    foreach (var g in objs.GroupBy(o => o.type).OrderByDescending(g => g.Count()).Take(12))
        if (round == 1) Console.WriteLine($"  type {g.Key} x{g.Count()}");
}
