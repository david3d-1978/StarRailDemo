using System.Text.Json;
using AnimeStudio;

namespace SrData;

// Layout-driven scene assembly: reads vendored StageData block JSONs (from the game's
// design data, mirrored in data/layout/<scene>/blocks/*.json) and instantiates every
// placed prefab at its world transform. Geometry comes from the fbx model containers;
// materials bind by stem-matching conventions (m_<stem> / <stem> variants).
public sealed class LayoutAssembler
{
    readonly SrdIndex _index;
    readonly BundleLoader _loader;
    readonly Game _game;

    public LayoutAssembler(SrdIndex index, BundleLoader loader, Game game)
    {
        _index = index; _loader = loader; _game = game;
    }

    public sealed class Placement
    {
        public string assetPath = "";
        public string terrainTexPath;
        public string stem = "";
        public float px, py, pz, rotX, rotY, rotZ, sx = 1, sy = 1, sz = 1;
        public string layer = "";
        public string block = "";
        public float[] bounds;
    }

    public static List<Placement> ParseStage(string[] blocks, string stageFile, string list = "StagePrefabInfoList")
    {
        var items = blocks.SelectMany(path => ParseBlock(path,list)).ToList();
        if (stageFile == null) return items;
        using var stage = JsonDocument.Parse(File.ReadAllText(stageFile));
        if (!stage.RootElement.TryGetProperty("BlockNodeConfigList",out var nodes)) return items;
        var groups = items.ToLookup(p => p.block,StringComparer.OrdinalIgnoreCase);
        foreach (var node in nodes.EnumerateArray())
        {
            if (!node.TryGetProperty("BlockName",out var name)) continue;
            float F(string key) => node.TryGetProperty(key,out var n) ? n.GetSingle() : 0;
            var x = F("PosX"); var y = F("PosY"); var z = F("PosZ"); var yaw = F("RotY");
            if (x == 0 && y == 0 && z == 0 && yaw == 0) continue;
            var s = MathF.Sin(yaw*MathF.PI/180);
            var c = MathF.Cos(yaw*MathF.PI/180);
            foreach (var p in groups[name.GetString()])
            {
                // Unity coordinates, before the client mirrors X. Keep local
                // bounds untouched for prefab identity checks in the resolver.
                (p.px,p.py,p.pz) = (x+c*p.px+s*p.pz,y+p.py,z-s*p.px+c*p.pz);
                p.rotY += yaw;
            }
        }
        return items;
    }

    // Parse one block json file into placements (missing numeric fields default to identity).
    public static List<Placement> ParseBlock(string path, string list = "StagePrefabInfoList")
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        var result = new List<Placement>();
        var blockName = Path.GetFileNameWithoutExtension(path);
        if (!doc.RootElement.TryGetProperty(list,out var entries)) return result;
        foreach (var item in entries.EnumerateArray())
        {
            if (!item.TryGetProperty("AssetPath", out var ap)) continue;
            if (item.TryGetProperty("Active", out var act) && act.GetInt32() == 0) continue;
            float F(string key, float def = 0) => item.TryGetProperty(key, out var v) ? (float)v.GetDouble() : def;
            float[] bounds = null;
            if (item.TryGetProperty("Bound", out var bound) && bound.ValueKind == JsonValueKind.Object &&
                bound.TryGetProperty("Center", out var center) && bound.TryGetProperty("Size", out var size))
            {
                float Axis(JsonElement v, string key) => v.TryGetProperty(key, out var n) ? n.GetSingle() : 0;
                bounds = new[] { Axis(center,"X"), Axis(center,"Y"), Axis(center,"Z"),
                    Axis(size,"X"), Axis(size,"Y"), Axis(size,"Z") };
            }
            var assetPath = ap.GetString()!.Replace('\\','/').TrimStart('/');
            if (assetPath.StartsWith("assets/asbres/", StringComparison.OrdinalIgnoreCase))
                assetPath = assetPath["assets/asbres/".Length..];
            result.Add(new Placement
            {
                assetPath = assetPath, bounds = bounds,
                terrainTexPath = item.TryGetProperty("TerrainTexPath",out var terrain) ? terrain.GetString() : null,
                stem = Path.GetFileNameWithoutExtension(assetPath).ToLowerInvariant(),
                px = F("PosX"), py = F("PosY"), pz = F("PosZ"),
                rotX = F("RotX"), rotY = F("RotY"), rotZ = F("RotZ"),
                sx = F("ScaleX", 1) == 0 ? 1 : F("ScaleX", 1),
                sy = F("ScaleY", 1) == 0 ? 1 : F("ScaleY", 1),
                sz = F("ScaleZ", 1) == 0 ? 1 : F("ScaleZ", 1),
                layer = item.TryGetProperty("LayerName", out var ln) ? ln.GetString() ?? "" : "",
                block = blockName,
            });
        }
        return result;
    }

    // Resolve a placement stem to its fbx model container path in the bundle index.
    // Tries exact stem, ±lod0 variants; returns null when unresolvable.
    public string? ResolveModelContainer(string stem, string chapter = "chapter01")
    {
        var mv = $"assets/asbres/stages/originalrespos/{chapter}/_dependencies/model/";
        var variants = new List<string> { stem };
        if (!stem.EndsWith("_lod0")) variants.Add(stem + "_lod0");
        else variants.Add(stem[..^5]);
        foreach (var v in variants.Distinct())
            if (_index.TryGet(mv + v + ".fbx", out _, out _)) return mv + v + ".fbx";
        return null;
    }
}
