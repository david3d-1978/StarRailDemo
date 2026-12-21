using System.Text.Json;
using System.Text.RegularExpressions;
using System.Security.Cryptography;

namespace SrData;

// A scene with StageData needs no registration. A module prefix also permits
// a preview of self-contained architecture before placement data is available.
public sealed class SceneCatalog(string layoutRoot)
{
    public record Definition(string name, string module, string group, float[] spawn, float yaw = 0, string chapter = null);
    readonly Dictionary<string, Definition> definitions = JsonSerializer.Deserialize<Dictionary<string,Definition>>(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "descriptors", "scenes.json")));

    public static bool Valid(string id) => Regex.IsMatch(id, @"\A[a-zA-Z0-9_-]{1,80}\z");
    public string[] Blocks(string id)
    {
        var dir = Path.Combine(layoutRoot, id, "blocks");
        return Directory.Exists(dir) ? Directory.GetFiles(dir, "*_BlockData.json")
            .Where(f => !Path.GetFileName(f).Contains("_BAT_", StringComparison.OrdinalIgnoreCase))
            .Order(StringComparer.Ordinal).ToArray() : [];
    }

    public Definition Lookup(string id)
    {
        if (!Valid(id)) return null;
        if (definitions.TryGetValue(id, out var def)) return def;
        return Blocks(id).Length > 0 ? new Definition(id,null,null,null) : null;
    }

    public object Scene(string id, Definition def) => new {
        format = "srd/1", type = "scene", sceneId = id, def.name,
        spawn = def.spawn ?? new float[] {0,1,0}, autoSpawn = def.spawn == null, def.yaw,
        parts = Array.Empty<object>(), materials = new Dictionary<string,object>(), requiresLayout = true,
        environmentModule = def.module,
        areas = definitions.Where(kv => def.group != null && kv.Value.group == def.group)
            .Select(kv => new { id = kv.Key, kv.Value.name }).ToArray()
    };

    public static string Revision(Definition def, string[] blocks)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(def));
        foreach (var file in blocks)
        {
            hash.AppendData(System.Text.Encoding.UTF8.GetBytes(Path.GetFileName(file)));
            hash.AppendData(File.ReadAllBytes(file));
        }
        return Convert.ToHexString(hash.GetHashAndReset())[..12];
    }

    public static string Chapter(Definition def, IEnumerable<LayoutAssembler.Placement> placements)
    {
        if (def?.chapter != null && Regex.IsMatch(def.chapter, "^chapter[a-z0-9_]+$")) return def.chapter;
        var chapter = placements.Select(p => Regex.Match(p.assetPath.ToLowerInvariant(), @"/(chapter[a-z0-9_]+)/"))
            .Where(m => m.Success).GroupBy(m => m.Groups[1].Value).OrderByDescending(g => g.Count()).FirstOrDefault();
        var prefix = Regex.Match(def?.module ?? "", @"^chap(\d+)_");
        return chapter?.Key ?? (prefix.Success ? "chapter"+prefix.Groups[1].Value : "chapter01");
    }

    public static List<LayoutAssembler.Placement> Module(SrdIndex index, string directory,
        string module, IEnumerable<string> extra)
    {
        var prefix = directory + module;
        return index.Prefix(prefix).Select(e => e.container).Concat(extra)
            .Where(p => p.StartsWith(prefix,StringComparison.Ordinal) && p.EndsWith(".prefab") &&
                (p == prefix+".prefab" || p.StartsWith(prefix+"_")) &&
                !Regex.IsMatch(p, @"_(sc|ao|lod[1-9]\d*)\.prefab$"))
            .Distinct().Order(StringComparer.Ordinal)
            .Select(p => new LayoutAssembler.Placement { stem = Path.GetFileNameWithoutExtension(p),
                assetPath = p["assets/asbres/".Length..], layer = "Module" }).ToList();
    }
}
