using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using AnimeStudio;
using SrData;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.Logging.AddConsole();
var app = builder.Build();

var cfg = app.Configuration.GetSection("SrData");
var indexPath = cfg["IndexPath"]!;
var blocksDir = cfg["BlocksDir"]!;
var fallbackDir = cfg["BlocksDirFallback"]!;
var cacheDir = cfg["CacheDir"]!;
Directory.CreateDirectory(cacheDir);

var game = GameManager.GetGame("SR");
var index = new SrdIndex(indexPath);
var loader = new BundleLoader(game, blocksDir, fallbackDir);
var assembler = new CharacterAssembler(index, loader, game);
var sceneAssembler = new SceneAssembler(index, loader, game);
var catalog = new SceneCatalog(cfg["LayoutDir"] ?? Path.Combine(AppContext.BaseDirectory, "layout"));

// in-flight/stats
var stats = new ConcurrentDictionary<string, long>();
void Bump(string key, long v = 1) => stats.AddOrUpdate(key, v, (_, a) => a + v);

// blob cache: sha256(content) -> file
string StoreBlob(byte[] bytes)
{
    var hash = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    var path = Path.Combine(cacheDir, hash + ".srd");
    if (!File.Exists(path))
    {
        File.WriteAllBytes(path + ".tmp", bytes);
        File.Move(path + ".tmp", path, true);
    }
    return hash;
}

byte[]? ReadBlob(string hash)
{
    if (hash.Length != 64 || !hash.All(c => char.IsAsciiHexDigitLower(c))) return null;
    var path = Path.Combine(cacheDir, hash + ".srd");
    return File.Exists(path) ? File.ReadAllBytes(path) : null;
}

// character descriptors live next to the executable
var descDir = Path.Combine(AppContext.BaseDirectory, "descriptors");
Directory.CreateDirectory(descDir);

app.MapGet("/srd/health", () => Results.Json(new { ok = true, version = "srd/1", cacheDir, blobs = Directory.GetFiles(cacheDir, "*.srd").Length }));

app.MapGet("/srd/stats", () => Results.Json(stats.ToDictionary(kv => kv.Key, kv => kv.Value)));

app.MapGet("/srd/blob/{hash}", (string hash) =>
{
    var data = ReadBlob(hash);
    if (data == null) return Results.NotFound();
    Bump("blob.hits");
    return Results.Bytes(data, "application/octet-stream");
});

// The V2 profile names sky textures directly, outside stage dependencies.
// Only indexed files in this single bundle folder can be requested.
app.MapGet("/srd/sky/{file}", (string file) =>
{
    if (!System.Text.RegularExpressions.Regex.IsMatch(file, @"^[a-z0-9_-]+\.(tga|png)$"))
        return Results.BadRequest();
    if (!index.TryGet("assets/asbres/skybox/" + file, out var block, out var offset)) return Results.NotFound();
    var manager = loader.Load(new[] { (block,offset) });
    try
    {
        var name = Path.GetFileNameWithoutExtension(file);
        var texture = manager.assetsFileList.SelectMany(f => f.Objects).OfType<Texture2D>()
            .FirstOrDefault(t => string.Equals(t.m_Name,name,StringComparison.OrdinalIgnoreCase));
        if (texture == null) return Results.NotFound();
        return Results.Bytes(Serializers.SerializeTexture(texture), "application/octet-stream");
    }
    finally { manager.Clear(); }
});

// CAB hash -> container path reverse map: material containers report their archive
// identity (CAB-xxx) once loaded, which is the key externals use to reference them.
// Built lazily per path-prefix, cached on disk so the scan cost is one-time.
var cabMapCache = new ConcurrentDictionary<string, Dictionary<string, string>>(StringComparer.OrdinalIgnoreCase);
string CabMapPath(string prefix) => Path.Combine(cacheDir, "cabmap_v2_" +
    Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(prefix.ToLowerInvariant())))[..16] + ".json");

// ensure the CAB reverse map for a container path prefix is built (disk-cached after first scan)
void EnsureCabMap(string prefix)
{
    if (cabMapCache.ContainsKey(prefix)) return;
    var cacheFile = CabMapPath(prefix);
    if (File.Exists(cacheFile))
    {
        var disk = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(cacheFile))!;
        cabMapCache[prefix] = new Dictionary<string, string>(disk, StringComparer.OrdinalIgnoreCase);
        return;
    }
    var entries2 = index.Prefix(prefix).Select(e => (e.block, e.offset, e.container)).Distinct().ToList();
    var map2 = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    foreach (var batch in entries2.GroupBy(e => e.block).SelectMany(g => g.Chunk(80)))
    {
        var bl = batch.ToList();
        if (bl.Count == 0) continue;
        AssetsManager am2;
        try { am2 = loader.Load(bl.Select(b => (b.block, b.offset))); }
        catch { continue; }
        // Load orders chunks by offset. Pair the CAB with the container
        // in that serialized file, never with an input list position.
        var requested = bl.Select(e => e.container).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var file in am2.assetsFileList)
        {
            var hash = System.Text.RegularExpressions.Regex.Match(file.fileName ?? "", @"CAB-([0-9a-f]{32})");
            if (!hash.Success) continue;
            var key = file.Objects.OfType<AssetBundle>().SelectMany(b => b.m_Container)
                .Select(c => c.Key).FirstOrDefault(requested.Contains);
            if (key != null) map2[hash.Groups[1].Value] = key.ToLowerInvariant();
        }
        am2.Clear();
    }
    cabMapCache[prefix] = map2;
    Directory.CreateDirectory(Path.GetDirectoryName(cacheFile)!);
    File.WriteAllText(cacheFile, System.Text.Json.JsonSerializer.Serialize(map2));
}

// look up a CAB hash across all built maps
string? CabLookup(string hash)
{
    foreach (var mp in cabMapCache.Values)
        if (mp.TryGetValue(hash, out var c2)) return c2;
    return null;
}

app.MapGet("/srd/debug/cabmap", (string prefix) =>
{
    try
    {
        var cacheFile = CabMapPath(prefix);
        if (cabMapCache.TryGetValue(prefix, out var existing))
            return Results.Json(new { entries = existing.Count, cached = true });
        if (File.Exists(cacheFile))
        {
            var disk = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(cacheFile))!;
            cabMapCache[prefix] = new Dictionary<string, string>(disk, StringComparer.OrdinalIgnoreCase);
            return Results.Json(new { entries = disk.Count, cached = true, fromDisk = true });
        }
        EnsureCabMap(prefix);
        return Results.Json(new { entries = cabMapCache[prefix].Count, cached = false });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/prefabmats", (string path, string matprefix) =>
{
    // test whether external material references in a prefab resolve when the candidate
    // material containers are loaded into the same AssetsManager
    try
    {
        var items = index.Prefix(path).Select(e => (e.block, e.offset)).Distinct().ToList();
        IEnumerable<(string block, long offset)> matEntries;
        if (matprefix == "cab:")
        {
            // two-phase precise resolution: load prefab alone, read its externals, look
            // each up in the CAB map, then load exactly those material containers
            var preAm = loader.Load(items);
            var needed = new List<(string block, long offset)>();
            foreach (var pf in preAm.assetsFileList)
            {
                if (pf.m_Externals == null) continue;
                foreach (var ext in pf.m_Externals)
                {
                    var mm = System.Text.RegularExpressions.Regex.Match(ext.pathName ?? "", @"CAB-([0-9a-f]{32})");
                    if (!mm.Success) continue;
                    foreach (var mp in cabMapCache.Values)
                        if (mp.TryGetValue(mm.Groups[1].Value, out var cont))
                            if (index.TryGet(cont, out var mb, out var mo)) needed.Add((mb, mo));
                }
            }
            matEntries = needed.Distinct().ToList();
        }
        else if (matprefix == "block:")
        {
            // same-block scan: every serialized file sharing the prefab's block hash —
            // shared materials typically live in the same block family
            var blocks = items.Select(i => i.block).ToHashSet(StringComparer.OrdinalIgnoreCase);
            matEntries = index.Prefix("assets/").Where(e2 => blocks.Contains(e2.block)).Select(e2 => (e2.block, e2.offset)).Distinct().Take(400).ToList();
        }
        else
        {
            matEntries = index.Prefix("assets/asbres/stages/originalrespos/chapter01/_dependencies/material/" + matprefix)
                .Select(e => (e.block, e.offset)).Distinct().Take(40).ToList();
        }
        var all = items.Concat(matEntries).ToList();
        var am = loader.Load(all);
        // CAB-map hit test: report which externals of the prefab files are covered by
        // the known material-container map (validates the resolution route)
        var cabHits = new List<object>();
        foreach (var f2 in am.assetsFileList)
        {
            if (f2.m_Externals == null || f2.m_Externals.Count == 0) continue;
            foreach (var kv in cabMapCache.SelectMany(x => x.Value))
            {
                // reverse lookup is value->key; skip - handled below per external
                break;
            }
            var hits = new List<object>();
            foreach (var ext in f2.m_Externals)
            {
                var mm = System.Text.RegularExpressions.Regex.Match(ext.pathName ?? "", @"CAB-([0-9a-f]{32})");
                if (!mm.Success) continue;
                var h = mm.Groups[1].Value;
                string? container = null;
                foreach (var mp in cabMapCache.Values)
                    if (mp.TryGetValue(h, out var c2)) { container = c2; break; }
                hits.Add(new { cab = h, inMap = container != null, container });
            }
            if (hits.Count > 0) cabHits.Add(new { file = (f2.fullName ?? "").Substring(Math.Max(0, (f2.fullName ?? "").Length - 40)), externals = hits });
        }
        var report = new List<object>();
        foreach (var f in am.assetsFileList)
        {
            foreach (var go in f.Objects.OfType<GameObject>())
            {
                if (go.m_MeshRenderer == null) continue;
                var slots = new List<object>();
                foreach (var pp in go.m_MeshRenderer.m_Materials)
                {
                    if (pp.TryGet<Material>(out var mat))
                        slots.Add(new { resolved = true, name = mat.m_Name, pid = pp.m_PathID, fid = pp.m_FileID });
                    else
                        slots.Add(new { resolved = false, pid = pp.m_PathID, fid = pp.m_FileID });
                }
                report.Add(new { node = go.m_Name, slots });
            }
        }
        var totalMats = am.assetsFileList.SelectMany(f2 => f2.Objects).OfType<Material>().Count();
        // file identities: what archive path does each loaded serialized file carry,
        // vs what the prefab's externals table expects — the matching key for resolution
        var fileIds = am.assetsFileList.Select(f3 => new {
            path = f3.fullName ?? f3.fileName ?? "",
            externals = f3.m_Externals?.Select(e => e.pathName ?? "").ToArray() ?? Array.Empty<string>(),
        }).ToArray();
        return Results.Json(new { loadedMaterialObjects = totalMats, report, fileIds, cabHits });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/prefab", (string path) =>
{
    try
    {
        var entries = index.Prefix(path);
        if (entries.Count == 0) return Results.Json(new { error = "no entries" });
        var distinct = entries.Select(e => (e.block, e.offset)).Distinct().ToList();
        var am = loader.Load(distinct);
        var report = new List<object>();
        foreach (var f in am.assetsFileList)
        {
            // hierarchy: transforms tell parentage; renderers tell mesh/material refs
            var gos = f.Objects.OfType<GameObject>().ToDictionary(g => g.m_PathID);
            var trs = f.Objects.OfType<Transform>().ToDictionary(t => t.m_PathID);
            var nodes = new List<object>();
            foreach (var kv in trs)
            {
                var t = kv.Value;
                var goId = t.m_GameObject.m_PathID;
                gos.TryGetValue(goId, out var go);
                var comps = new List<string>();
                if (go != null)
                {
                    if (go.m_MeshRenderer != null)
                    {
                        var mats = go.m_MeshRenderer.m_Materials.Select(m => m.m_PathID + "@" + m.m_FileID).ToArray();
                        comps.Add("MeshRenderer[" + string.Join(",", mats) + "]");
                    }
                    if (go.m_MeshFilter != null)
                        comps.Add("MeshFilter[mesh=" + go.m_MeshFilter.m_Mesh.m_PathID + "@" + go.m_MeshFilter.m_Mesh.m_FileID + "]");
                    if (go.m_Animator != null) comps.Add("Animator");
                }
                nodes.Add(new
                {
                    name = go?.m_Name ?? "?",
                    father = t.m_Father.m_PathID,
                    self = kv.Key,
                    pos = new[] { t.m_LocalPosition.X, t.m_LocalPosition.Y, t.m_LocalPosition.Z },
                    rot = new[] { t.m_LocalRotation.X, t.m_LocalRotation.Y, t.m_LocalRotation.Z, t.m_LocalRotation.W },
                    scale = new[] { t.m_LocalScale.X, t.m_LocalScale.Y, t.m_LocalScale.Z },
                    comps,
                });
            }
            // meshes + materials inventory in-file
            var meshObjs = f.Objects.OfType<Mesh>().Select(m2 => new { m2.m_Name, m2.m_PathID }).ToArray();
            var matObjs = f.Objects.OfType<Material>().Select(m3 => new { m3.m_Name, m3.m_PathID }).ToArray();
            report.Add(new { nodes, meshes = meshObjs, materials = matObjs, externals = f.m_Externals.Select((x,i) => (i+1) + ":" + x.pathName).ToArray() });
        }
        return Results.Json(report);
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message + "|" + ex.StackTrace?.Substring(0, Math.Min(200, ex.StackTrace?.Length ?? 0)) }); }
});

app.MapGet("/srd/debug/mergediag/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;
        var bodyType = desc.TryGetValue("bodyType", out var bt) ? bt.GetString() : "girl";
        var result = assembler.Assemble(container, new[] { "Avatar_Mar_7th_00_Adv_Ani_Run" }, bodyType);
        var commonFound = (result.CommonClips ?? new List<AnimationClip>()).Select(c => c.m_Name).ToArray();
        var conv = result.Model.AnimationList.Select(a => new
        {
            name = a.Name,
            tracks = a.TrackList.Count,
            mainBones = a.TrackList.Count(t => (t.Path ?? "").EndsWith("/Knee_L") || (t.Path ?? "").EndsWith("/Hip_L")),
            samplePaths = a.TrackList.Select(t => t.Path).Where(p => p != null && p.Contains("Knee")).Take(2).ToArray(),
        }).ToArray();
        return Results.Json(new { bodyType, commonFound, conv });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/commonbindings/{clip}", (string clip) =>
{
    try
    {
        var entries = index.Prefix("assets/asbres/characters/avatar/00_common/animation/");
        if (entries.Count == 0) return Results.Json(new { error = "no common animation containers" });
        var distinct = entries.Select(e => (e.block, e.offset)).Distinct().ToList();
        var am = loader.Load(distinct);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        var clips = objects.OfType<AnimationClip>().Where(c => c.m_Name.Contains(clip, StringComparison.OrdinalIgnoreCase)).Take(4).ToArray();
        var report = clips.Select(c =>
        {
            var bc = c.m_ClipBindingConstant ?? c.m_MuscleClip.m_Clip.ConvertValueArrayToGenericBinding();
            var gb = bc.genericBindings;
            return new
            {
                name = c.m_Name,
                total = gb.Count,
                transform = gb.Count(b => b.typeID == ClassIDType.Transform),
                animator = gb.Count(b => b.typeID == ClassIDType.Animator),
                distinctPaths = gb.Where(b => b.typeID == ClassIDType.Transform).Select(b => b.path).Distinct().Count(),
            };
        }).ToArray();
        return Results.Json(new { clipCount = clips.Length, report });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/bindings/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var am = assembler.LoadCharacterAssets(desc["container"].GetString()!);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        var clip = objects.OfType<AnimationClip>().First(c => c.m_Name == "Avatar_Mar_7th_00_Adv_Ani_Run");
        var bc = clip.m_ClipBindingConstant ?? clip.m_MuscleClip.m_Clip.ConvertValueArrayToGenericBinding();
        var gb = bc.genericBindings;
        var byType = gb.GroupBy(b => b.typeID.ToString() + "/attr" + b.attribute)
            .Select(g => new { key = g.Key, count = g.Count() }).ToArray();
        // path hash resolution test: how many transform bindings have nonzero path
        var transformCount = gb.Count(b => b.typeID == ClassIDType.Transform);
        var animatorCount = gb.Count(b => b.typeID == ClassIDType.Animator);
        var nonzeroPath = gb.Count(b => b.typeID == ClassIDType.Transform && b.path != 0);
        var distinctPaths = gb.Where(b => b.typeID == ClassIDType.Transform).Select(b => b.path).Distinct().Count();
        return Results.Json(new { total = gb.Count, transformCount, animatorCount, nonzeroPath, distinctPaths, byType = byType.Take(8) });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/allclips/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;
        var am = assembler.LoadCharacterAssets(container);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        var report = objects.OfType<AnimationClip>().Select(c => new
        {
            name = c.m_Name,
            rot = c.m_RotationCurves?.Count ?? 0,
            pos = c.m_PositionCurves?.Count ?? 0,
            acl = c.m_MuscleClip?.m_Clip?.m_ACLClip.IsSet == true ? (int)c.m_MuscleClip.m_Clip.m_ACLClip.CurveCount : 0,
            dense = c.m_MuscleClip?.m_Clip?.m_DenseClip != null ? (int)c.m_MuscleClip.m_Clip.m_DenseClip.m_CurveCount : 0,
        }).OrderByDescending(x => x.rot).Take(10).ToArray();
        var total = objects.OfType<AnimationClip>().Count();
        var withRot = objects.OfType<AnimationClip>().Count(c => (c.m_RotationCurves?.Count ?? 0) > 0);
        return Results.Json(new { total, withRot, top = report });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/trackpaths/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;
        var result = assembler.Assemble(container, new[] { "Avatar_Mar_7th_00_Adv_Ani_Run" });
        var anim = result.Model.AnimationList.FirstOrDefault();
        if (anim == null) return Results.Json(new { error = "no anim converted" });
        var leaves = anim.TrackList.Select(t => (t.Path ?? "").Split('/').Last())
            .GroupBy(x => x).Select(g => g.Key).OrderBy(x => x).ToArray();
        var mainBones = new[] { "Root_M", "Spine1_M", "Hip_L", "Knee_L", "Ankle_L", "Shoulder_R", "Neck_M", "Head_M" };
        return Results.Json(new
        {
            trackCount = anim.TrackList.Count,
            mainPresent = mainBones.ToDictionary(b => b, b => leaves.Contains(b)),
            samplePaths = anim.TrackList.Select(t => t.Path).Take(6).ToArray(),
            leafCount = leaves.Length,
            rotCounts = anim.TrackList.Where(t => mainBones.Contains((t.Path ?? "").Split('/').Last()))
                .Select(t => (t.Path, rot: t.Rotations.Count, pos: t.Translations.Count)).Take(8).ToArray(),
        });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/debug/clipinfo/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        if (!File.Exists(descPath)) return Results.NotFound(new { error = "unknown character" });
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;
        var am = assembler.LoadCharacterAssets(container);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();
        var clips = objects.OfType<AnimationClip>().Where(c => c.m_Name.Contains("Run") && !c.m_Name.Contains("Stop") && !c.m_Name.Contains("Turn") && !c.m_Name.Contains("Fast")).Take(2);
        var report = new List<object>();
        foreach (var c in clips)
        {
            var mc = c.m_MuscleClip;
            report.Add(new
            {
                name = c.m_Name,
                compressed = c.m_Compressed,
                rotationCurves = c.m_RotationCurves?.Count ?? -1,
                positionCurves = c.m_PositionCurves?.Count ?? -1,
                scaleCurves = c.m_ScaleCurves?.Count ?? -1,
                floatCurves = c.m_FloatCurves?.Count ?? -1,
                muscleStreamed = mc.m_Clip != null ? (int)mc.m_Clip.m_StreamedClip.curveCount : -1,
                muscleDense = mc.m_Clip?.m_DenseClip != null ? (int)mc.m_Clip.m_DenseClip.m_CurveCount : -1,
                aclSet = mc.m_Clip?.m_ACLClip.IsSet ?? false,
                aclCurves = mc.m_Clip?.m_ACLClip.IsSet == true ? (int)mc.m_Clip.m_ACLClip.CurveCount : -1,
                bindingConst = c.m_ClipBindingConstant != null,
            });
        }
        return Results.Json(report);
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }); }
});

app.MapGet("/srd/character/{id}", (string id) =>
{
    var swTotal = Stopwatch.StartNew();
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        if (!File.Exists(descPath)) return Results.NotFound(new { error = "unknown character " + id });
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;

        // clip aliases: name in unity -> alias
        var clipMap = desc.TryGetValue("clips", out var ce)
            ? ce.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!)
            : new Dictionary<string, string>();
        var wanted = clipMap.Values.ToArray();

        // manifest-level cache: assembly output is deterministic per character+game data,
        // blobs are already content-addressed on disk, so a cached manifest replays instantly.
        var manifestCache = Path.Combine(cacheDir, "manifest_" + id + ".json");
        if (File.Exists(manifestCache))
        {
            Bump("manifest.hits");
            return Results.Text(File.ReadAllText(manifestCache), "application/json");
        }

        var bodyType = desc.TryGetValue("bodyType", out var bt) ? bt.GetString() : "girl";
        var sw = Stopwatch.StartNew();
        var result = assembler.Assemble(container, wanted, bodyType);
        var loadMs = sw.ElapsedMilliseconds;

        // model blob
        sw.Restart();
        var modelBytes = Serializers.SerializeModel(result.Model);
        var modelHash = StoreBlob(modelBytes);
        var modelMs = sw.ElapsedMilliseconds;

        // clip blobs (match by unity clip name)
        var clips = new Dictionary<string, object>();
        // index converted common clips by name for merging
        var commonNames = new HashSet<string>((result.CommonClips ?? new List<AnimationClip>()).Select(c => c.m_Name), StringComparer.OrdinalIgnoreCase);
        var commonByName = result.Model.AnimationList
            .Where(a => commonNames.Contains(a.Name))
            .ToDictionary(a => a.Name, StringComparer.OrdinalIgnoreCase);
        foreach (var anim in result.Model.AnimationList)
        {
            if (commonNames.Contains(anim.Name)) continue; // never serve base clips directly
            var alias = clipMap.FirstOrDefault(kv => kv.Value.Equals(anim.Name, StringComparison.OrdinalIgnoreCase)).Key;
            if (alias == null) continue;
            // merge body-type base tracks into the character accessory clip
            var suffix2 = anim.Name.StartsWith("Avatar_") ? anim.Name.Substring("Avatar_".Length) : anim.Name;
            var mi = suffix2.IndexOf("_Adv_") >= 0 ? suffix2.Substring(suffix2.IndexOf("_Adv_") + 1)
                   : suffix2.IndexOf("_Ani_") >= 0 ? suffix2.Substring(suffix2.IndexOf("_Ani_") + 1)
                   : null;
            if (mi != null && commonByName.TryGetValue("Avatar_" + bodyType + "_" + mi, out var baseAnim))
            {
                var existing = new HashSet<string>(anim.TrackList.Select(t => t.Path + "|rot"));
                foreach (var track in baseAnim.TrackList)
                {
                    if (string.IsNullOrEmpty(track.Path)) continue;
                    // no overlap expected (base = main skeleton, character = accessories), but never duplicate
                    if (!existing.Contains(track.Path + "|rot")) anim.TrackList.Add(track);
                }
            }
            var bytes = Serializers.SerializeClip(anim);
            clips[alias] = new { url = "/srd/blob/" + StoreBlob(bytes), type = "clip", name = anim.Name };
        }

        // materials + textures
        var materialsOut = new Dictionary<string, object>();
        var texCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string? TexUrl(string? name)
        {
            if (string.IsNullOrEmpty(name)) return null;
            if (!result.TexturesByName.TryGetValue(name, out var tex)) return null;
            if (texCache.TryGetValue(name, out var h)) return h;
            var bytes = Serializers.SerializeTexture(tex);
            h = StoreBlob(bytes);
            texCache[name] = h;
            return h;
        }
        object TexRef(string? name)
        {
            var h = TexUrl(name);
            return h == null ? null! : new { url = "/srd/blob/" + h, type = "texture" };
        }

        var overlays = desc.TryGetValue("materials", out var me)
            ? me.EnumerateObject().ToDictionary(p => p.Name, p => p.Value, StringComparer.OrdinalIgnoreCase)
            : new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);

        foreach (var kv in result.MaterialsByName)
        {
            var mat = kv.Value;
            var entry = new Dictionary<string, object>();
            // texture slots from the unity material
            foreach (var texEnv in mat.m_SavedProperties.m_TexEnvs)
            {
                if (!texEnv.Value.m_Texture.TryGet<Texture2D>(out var t)) continue;
                var slot = texEnv.Key;
                object? r = slot switch
                {
                    "_MainTex" or "_BaseMap" => TexRef(t.m_Name),
                    "_LightMap" => TexRef(t.m_Name),
                    _ => null,
                };
                if (r != null) entry[slot == "_LightMap" ? "mask" : "map"] = r;
            }
            // colors/floats passthrough
            var colors = new Dictionary<string, object>();
            foreach (var c in mat.m_SavedProperties.m_Colors)
                colors[c.Key] = new[] { c.Value.R, c.Value.G, c.Value.B, c.Value.A };
            var floats = new Dictionary<string, object>();
            foreach (var f in mat.m_SavedProperties.m_Floats)
                floats[f.Key] = f.Value;
            entry["colors"] = colors;
            entry["floats"] = floats;
            // descriptor overlay: toon kind, ramps, fill, explicit texture names
            if (overlays.TryGetValue(kv.Key, out var ov))
            {
                foreach (var prop in ov.EnumerateObject())
                {
                    if (prop.Name is "map" or "mask" or "rampWarm" or "rampCool")
                        entry[prop.Name] = TexRef(prop.Value.GetString());
                    else if (prop.Name == "toon")
                        entry[prop.Name] = JsonSerializer.Deserialize<Dictionary<string, object>>(prop.Value.GetRawText())!;
                    else
                        entry[prop.Name] = JsonSerializer.Deserialize<object>(prop.Value.GetRawText())!;
                }
            }
            materialsOut[kv.Key] = entry;
        }

        var meshesOverlay = desc.TryGetValue("meshes", out var ms)
            ? JsonSerializer.Deserialize<Dictionary<string, object>>(ms.GetRawText())!
            : new Dictionary<string, object>();

        var preload = new List<string> { "/srd/blob/" + modelHash };
        preload.AddRange(clips.Values.Select(c => ((dynamic)c).url as string ?? ((JsonElement)c).GetProperty("url").GetString()!));
        foreach (var h in texCache.Values) preload.Add("/srd/blob/" + h);

        var manifest = new Dictionary<string, object>
        {
            ["id"] = id,
            ["displayName"] = desc.TryGetValue("displayName", out var dn) ? dn.GetString()! : id,
            ["height"] = desc.TryGetValue("height", out var ht) ? ht.GetDouble() : 1.6,
            ["format"] = "srd/1",
            ["model"] = new { url = "/srd/blob/" + modelHash, type = "mesh" },
            ["clips"] = clips,
            ["meshes"] = meshesOverlay,
            ["materials"] = materialsOut,
            ["preload"] = preload.Distinct().ToArray(),
            ["timing"] = new { loadMs, modelMs, totalMs = swTotal.ElapsedMilliseconds },
        };
        Bump("character.requests");
        var jsonOut = JsonSerializer.Serialize(manifest);
        try { File.WriteAllText(manifestCache, jsonOut); } catch { }
        return Results.Text(jsonOut, "application/json");
    }
    catch (Exception ex)
    {
        Bump("character.errors");
        return Results.Json(new { error = ex.Message, type = ex.GetType().Name, trace = ex.ToString() }, statusCode: 500);
    }
});


app.MapGet("/srd/debug/skinning/{id}", (string id) =>
{
    try
    {
        var descPath = Path.Combine(descDir, id + ".json");
        var desc = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(File.ReadAllText(descPath))!;
        var container = desc["container"].GetString()!;
        var result = assembler.Assemble(container, Array.Empty<string>());
        var model = result.Model;

        // quaternion/vector helpers (x,y,z,w)
        static float[] QMul(float[] a, float[] b) => new[]
        {
            a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],
            a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
            a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],
            a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2],
        };
        static float[] QRot(float[] q, float x, float y, float z)
        {
            // rotate vector by quaternion
            var u = new[]{q[0],q[1],q[2]};
            var uv = new[]{u[1]*z-u[2]*y, u[2]*x-u[0]*z, u[0]*y-u[1]*x};
            var uuv = new[]{u[1]*uv[2]-u[2]*uv[1], u[2]*uv[0]-u[0]*uv[2], u[0]*uv[1]-u[1]*uv[0]};
            return new[]
            {
                x + 2*(q[3]*uv[0]+uuv[0]),
                y + 2*(q[3]*uv[1]+uuv[1]),
                z + 2*(q[3]*uv[2]+uuv[2]),
            };
        }

        // compute world pos/rot per frame path via recursion
        var world = new Dictionary<string, (float[] pos, float[] rot)>();
        void Walk(ImportedFrame f, float[] pPos, float[] pRot, string prefix)
        {
            var lp = new[]{ f.LocalPosition.X, f.LocalPosition.Y, f.LocalPosition.Z };
            var lr = new[]{ f.LocalRotation.X, f.LocalRotation.Y, f.LocalRotation.Z, f.LocalRotation.W };
            var scaled = new[]{ lp[0]*1f, lp[1]*1f, lp[2]*1f };
            var rp = QRot(pRot, scaled[0], scaled[1], scaled[2]);
            var wPos = new[]{ pPos[0]+rp[0], pPos[1]+rp[1], pPos[2]+rp[2] };
            var wRot = QMul(pRot, lr);
            world[f.Path] = (wPos, wRot);
            for (int i = 0; i < f.Count; i++) Walk(f[i], wPos, wRot, prefix);
        }
        var root = model.RootFrame;
        var rlp = new[]{ root.LocalPosition.X, root.LocalPosition.Y, root.LocalPosition.Z };
        var rlr = new[]{ root.LocalRotation.X, root.LocalRotation.Y, root.LocalRotation.Z, root.LocalRotation.W };
        world[root.Path] = (rlp, rlr);
        for (int i = 0; i < root.Count; i++) Walk(root[i], rlp, rlr, "");

        var report = new List<object>();
        foreach (var im in model.MeshList.Where(m => m.BoneList is { Count: > 0 }))
        {
            var diffs = new List<double>();
            var samples = new List<object>();
            var first = im.BoneList!.Take(6).ToList();
            for (int bi = 0; bi < im.BoneList.Count; bi++)
            {
                var bone = im.BoneList[bi];
                if (!world.TryGetValue(bone.Path ?? "", out var w)) continue;
                // inverse of bindpose via numerics
                var m = bone.Matrix;
                var nm = new System.Numerics.Matrix4x4(
                    m.M00, m.M01, m.M02, m.M03,
                    m.M10, m.M11, m.M12, m.M13,
                    m.M20, m.M21, m.M22, m.M23,
                    m.M30, m.M31, m.M32, m.M33);
                if (!System.Numerics.Matrix4x4.Invert(nm, out var inv)) continue;
                // bind translation = inverse bindpose translation? bindpose maps mesh->bone; its inverse is bone-in-mesh-space world
                var bt = new[]{ inv.M41, inv.M42, inv.M43 };
                var dx = bt[0]-w.pos[0]; var dy = bt[1]-w.pos[1]; var dz = bt[2]-w.pos[2];
                diffs.Add(Math.Sqrt(dx*dx+dy*dy+dz*dz));
                if (bi < 6) samples.Add(new { bone = bone.Path?.Split('/').Last(), bindT = bt.Select(v => Math.Round(v,3)), restT = w.pos.Select(v => Math.Round(v,3)) });
            }
            if (diffs.Count > 0)
                report.Add(new
                {
                    mesh = im.Path.Split('/').Last(),
                    bones = diffs.Count,
                    minDiff = Math.Round(diffs.Min(),4),
                    maxDiff = Math.Round(diffs.Max(),4),
                    meanDiff = Math.Round(diffs.Average(),4),
                    samples,
                });
        }
        return Results.Json(new { report });
    }
    catch (Exception ex)
    {
        return Results.Json(new { error = ex.Message }, statusCode: 500);
    }
});


// Generic scene assembly: matcher-driven container discovery so any static stage scene
// can be direct-read. Scenes register a filename matcher; museum keeps its exact endpoint.
object AssembleScene(
    SrdIndex index, SceneAssembler sceneAssembler, string cacheDir,
    string sceneId, string displayName,
    Func<string, bool> modelMatch, Func<string, bool> matMatch, Func<string, bool> texMatch,
    float[] spawn, Func<string, string> roomOf)
{
    var swTotal = System.Diagnostics.Stopwatch.StartNew();
    const string modelDir = "assets/asbres/stages/originalrespos/chapter01/_dependencies/model/";
    const string matDir = "assets/asbres/stages/originalrespos/chapter01/_dependencies/material/";
    const string texDir = "assets/asbres/stages/originalrespos/chapter01/_dependencies/texture/";

    // discover containers by scanning the dependency dirs with matchers
    var modelContainers = new List<string>();
    var allBundles = new List<(string block, long offset)>();
    foreach (var e in index.Prefix(modelDir))
    {
        var stem = e.container[modelDir.Length..];
        if (!stem.EndsWith(".fbx", StringComparison.OrdinalIgnoreCase)) continue;
        if (!modelMatch(stem)) continue;
        // keep only lod0/unsuffixed — loading every LOD variant stacks copies and z-fights
        var lodm = System.Text.RegularExpressions.Regex.Match(stem, @"_lod(\d+)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (lodm.Success && lodm.Groups[1].Value != "0") continue;
        modelContainers.Add(e.container);
        allBundles.Add((e.block, e.offset));
    }
    foreach (var e in index.Prefix(matDir))
    {
        var stem = e.container[matDir.Length..];
        if (!stem.EndsWith(".mat", StringComparison.OrdinalIgnoreCase)) continue;
        if (!matMatch(stem)) continue;
        allBundles.Add((e.block, e.offset));
    }
    foreach (var e in index.Prefix(texDir))
    {
        var stem = e.container[texDir.Length..];
        if (!texMatch(stem)) continue;
        allBundles.Add((e.block, e.offset));
    }
    if (modelContainers.Count == 0) throw new InvalidDataException("no model containers matched for scene " + sceneId);

    var shared = sceneAssembler.LoadShared(allBundles);
    var sharedObjects = shared.assetsFileList.SelectMany(f => f.Objects).ToList();
    var materials = sharedObjects.OfType<Material>()
        .GroupBy(m => m.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
    var textures = sharedObjects.OfType<Texture2D>()
        .GroupBy(t => t.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

    var texCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    string? TexUrl(string? name)
    {
        if (string.IsNullOrEmpty(name)) return null;
        if (!textures.TryGetValue(name, out var t)) return null;
        if (texCache.TryGetValue(name, out var h)) return h;
        h = StoreBlob(Serializers.SerializeTexture(t));
        texCache[name] = h;
        return h;
    }
    object? TexRef(string? name)
    {
        var h = TexUrl(name);
        return h == null ? null : new { url = "/srd/blob/" + h, type = "texture" };
    }

    var matsOut = new Dictionary<string, object>();
    foreach (var kv in materials)
    {
        var mat = kv.Value;
        var entry = new Dictionary<string, object>();
        foreach (var texEnv in mat.m_SavedProperties.m_TexEnvs)
        {
            if (!texEnv.Value.m_Texture.TryGet<Texture2D>(out var t)) continue;
            var r = TexRef(t.m_Name);
            if (r == null) continue;
            var key = texEnv.Key.ToLowerInvariant();
            if (key.Contains("albedo") || key == "_maintex" || key == "_basemap") entry["map"] = r;
            else if (key.Contains("normal")) entry["normal"] = r;
            else entry[key.TrimStart('_')] = r;
        }
        var colors = new Dictionary<string, object>();
        foreach (var c in mat.m_SavedProperties.m_Colors) colors[c.Key] = new[] { c.Value.R, c.Value.G, c.Value.B, c.Value.A };
        var floats = new Dictionary<string, object>();
        foreach (var f in mat.m_SavedProperties.m_Floats) floats[f.Key] = f.Value;
        entry["colors"] = colors;
        entry["floats"] = floats;
        matsOut[kv.Key] = entry;
    }

    var parts = new List<object>();
    var preload = new List<string>();
    foreach (var container in modelContainers)
    {
        var stem = container.Substring(modelDir.Length);
        stem = stem.Substring(0, stem.Length - ".fbx".Length);
        bool collider = stem.Contains("collider", StringComparison.OrdinalIgnoreCase) || stem.EndsWith("_sc", StringComparison.OrdinalIgnoreCase);
        byte[] meshBytes;
        try
        {
            var conv = ConvertOneInShared(shared, stem);
            if (conv == null) { parts.Add(new { name = stem, error = "no converter" }); continue; }
            meshBytes = Serializers.SerializeModel(conv);
        }
        catch (Exception ex)
        {
            parts.Add(new { name = stem, error = ex.Message });
            continue;
        }
        var hash = StoreBlob(meshBytes);
        var url = "/srd/blob/" + hash;
        preload.Add(url);
        var room = roomOf(stem);
        parts.Add(new { name = stem, mesh = url, room, collider });
    }

    return new
    {
        name = displayName,
        format = "srd/1",
        type = "scene",
        spawn,
        materials = matsOut,
        parts,
        preload = preload.Distinct().ToArray(),
        timing = new { totalMs = swTotal.ElapsedMilliseconds },
    };
}


// Layout-driven instance placements: vendored StageData blocks -> world-space instances.
app.MapGet("/srd/layout/{id}", (string id) =>
{
    var sw = System.Diagnostics.Stopwatch.StartNew();
    if (!SceneCatalog.Valid(id)) return Results.BadRequest();
    var arena = id == "m305";
    var def = catalog.Lookup(id);
    var blocks = catalog.Blocks(id);
    if (def == null) return Results.NotFound();
    var stageFile = catalog.StageFile(id);
    var version = "_v17_" + SceneCatalog.Revision(def,blocks,stageFile);
    var cacheFile = Path.Combine(cacheDir, "manifest_layout_" + id + version + ".json");
    if (File.Exists(cacheFile))
        return Results.Text(File.ReadAllText(cacheFile), "application/json");
    try
    {
        var la = new LayoutAssembler(index, loader, game);
        var placements = LayoutAssembler.ParseStage(blocks,stageFile);
        var chapter = SceneCatalog.Chapter(def,placements);
        var preview = blocks.Length == 0 ? def.module : null;
        var fullMap = cfg["FullMapPath"] ?? Path.Combine(Path.GetDirectoryName(indexPath)!, "sr_full.map");
        var pipeline = new LayoutPipeline(index,loader,la,EnsureCabMap,CabLookup,fullMap);
        placements = pipeline.Resolve(placements,chapter,preview);
        if (placements.Count == 0)
            return Results.Json(new { error = "No placement data or indexed module" }, statusCode: 404);
        var byStem = pipeline.models;
        var unresolvedReasons = pipeline.missing;
        var unresolved = unresolvedReasons.Keys;
        var bindingErrors = pipeline.errors;
        var assetsOut = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        var meshBlobs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var preload = new List<string>();
        var convErrors = new Dictionary<string, string>();
        var neededMatContainers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var bindingEvidence = new Dictionary<string, object>();
        var projections = new Dictionary<string,Dictionary<string,object>>();
        var projectionErrors = new Dictionary<string,string>();
        var matDir = LayoutPipeline.Dependencies(chapter) + "material/";
        var prefabDirP = LayoutPipeline.Folder(chapter) + "prefab/";
        foreach (var (stem,result) in pipeline.prefabs)
        {
            var url = "/srd/blob/" + StoreBlob(result.bytes);
            var lod = pipeline.distant.TryGetValue(stem,out var lower) ?
                new { mesh = "/srd/blob/" + StoreBlob(lower.bytes), lower.container } : null;
            assetsOut[stem] = new { mesh = url, result.container, result.source, result.mats, lod };
            bindingEvidence[stem] = result.evidence;
            neededMatContainers.UnionWith(result.materials);
            preload.Add(url);
        }

        // load all model containers into one shared manager
        var modelBundles = new List<(string block, long offset)>();
        foreach (var c in byStem.Values.Distinct())
            foreach (var e in index.Prefix(c))
                modelBundles.Add((e.block, e.offset));
        var shared = sceneAssembler.LoadShared(modelBundles);

        // convert one mesh per unique stem; mesh blobs dedupe by container
        foreach (var kv in byStem)
        {
            var stem = kv.Key;
            var container = kv.Value;
            var fileStem = Path.GetFileNameWithoutExtension(container);
            if (!meshBlobs.TryGetValue(container, out var url))
            {
                var conv = ConvertOneInShared(shared, fileStem);
                if (conv == null) { convErrors[stem] = "no converter"; continue; }
                try
                {
                    var hash = StoreBlob(Serializers.SerializeModel(conv));
                    url = "/srd/blob/" + hash;
                    meshBlobs[container] = url;
                    preload.Add(url);
                }
                catch (Exception ex) { convErrors[stem] = ex.Message; continue; }
            }
            assetsOut[stem] = new { mesh = url, container, shadowOnly = pipeline.shadowOnly.Contains(stem) };
        }

        pipeline.LinkColliders(assetsOut,meshBlobs,bindingEvidence);

        // The two elevator placements are landings. Keep the moving lift
        // separate so it isn't counted as another static layout instance.
        object? lift = null;
        const string landing = "chap01_prop_dyna_m201_elevator_04_lod0";
        if (arena && assetsOut.ContainsKey(landing))
        {
            const string model = "chap01_prop_lift_03";
            var source = la.ResolveModelContainer(model);
            if (source != null)
            {
                try
                {
                    var bundles = index.Prefix(source).Select(e => (e.block, e.offset)).Distinct().ToList();
                    var conv = sceneAssembler.ConvertModelContainer(bundles);
                    var url = "/srd/blob/" + StoreBlob(Serializers.SerializeModel(conv));
                    lift = new { landing, mesh = url, container = source, mat = "M_Chap01_Prop_Lift_03" };
                    preload.Add(url);
                }
                catch (Exception ex) { convErrors[model] = ex.Message; }
            }
        }
        // instances: only for resolvable+converted assets
        var instances = new List<object>();
        var skipped = 0;
        foreach (var p in placements)
        {
            if (!assetsOut.ContainsKey(p.stem)) { skipped++; continue; }
            instances.Add(new
            {
                a = p.stem,
                pos = new[] { p.px, p.py, p.pz },
                rotY = p.rotY == 0 ? (float?)null : p.rotY,
                rotX = p.rotX == 0 ? (float?)null : p.rotX,
                rotZ = p.rotZ == 0 ? (float?)null : p.rotZ,
                scale = (p.sx == 1 && p.sy == 1 && p.sz == 1) ? (float[]?)null : new[] { p.sx, p.sy, p.sz },
                layer = p.layer,
            });
        }

        // material assembly: stem-match material containers per unique asset, then
        // load their texture containers so serialization embeds real texture blobs.
        var texDir = LayoutPipeline.Dependencies(chapter) + "texture/";
        var terrainMasks = new Dictionary<string,object>();
        var allMats = index.Prefix(matDir).Select(e => e.container).ToList();
        string CoreOf(string stem)
        {
            var c = stem;
            if (c.EndsWith("_lod0")) c = c[..^5];
            return c;
        }
        // longest-prefix matching: material core must prefix-match the asset core (m_ optional)
        var stemMatContainer = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        // variant-tolerant matching: exact longest-prefix first, then progressively
        // degrade the asset core — strip trailing variant tokens (_02/_b/_old) and
        // tolerate family-token mismatch (mr/arch/bd/prop naming drifts between model
        // and material authoring). Imperfect texture beats invisible geometry.
        string? MatchMat(string core, int minLen)
        {
            string? best = null; var bestLen = 0;
            foreach (var mc in allMats)
            {
                var mstem = Path.GetFileNameWithoutExtension(mc).ToLowerInvariant();
                var mcore = mstem.StartsWith("m_") ? mstem[2..] : mstem;
                if (arena)
                {
                    if (mcore.Contains("aovmat") || mcore.Contains("_snow") || mcore.Contains("pattem")) continue;
                    if (mcore == core || mcore == core + "_lod") return mc;
                    if (core == "chap01_bd_under" || core == "chap01_prop") continue;
                }
                if (mcore.Length < minLen) continue;
                if (core.StartsWith(mcore, StringComparison.OrdinalIgnoreCase) || mcore.StartsWith(core, StringComparison.OrdinalIgnoreCase))
                    if (mcore.Length > bestLen) { bestLen = mcore.Length; best = mc; }
            }
            return best;
        }
        foreach (var stem in byStem.Keys)
        {
            if (pipeline.shadowOnly.Contains(stem)) continue;
            var core = CoreOf(stem);
            string? best = MatchMat(core, 8);
            if (arena && core == "chap01_bdp_grab_01") best = MatchMat("chap01_prop_grab_01", 8);
            if (best == null)
            {
                // degrade: iteratively strip trailing variant tokens then retry
                var degraded = core;
                for (var round = 0; round < 3 && best == null; round++)
                {
                    var stripped = System.Text.RegularExpressions.Regex.Replace(degraded, @"(_\d+[a-z]?|_[a-z]|_old|_sc)$", "");
                    if (stripped == degraded) stripped = System.Text.RegularExpressions.Regex.Replace(degraded, @"\d+[a-z]?$", "");
                    if (stripped == degraded || stripped.Length < 10) break;
                    degraded = stripped;
                    best = MatchMat(degraded, 8);
                }
                // family-tolerant: match on the tail after the family token
                if (best == null)
                {
                    var tailm = System.Text.RegularExpressions.Regex.Match(core, @"^chap01_(?:mr|arch|bd|bds|bdp|bdc|grd|prop|mt|closeview)_(.+)$");
                    if (tailm.Success)
                    {
                        var tail = tailm.Groups[1].Value;
                        // guarded family-tolerant matching: score every candidate instead of
                        // taking the first arbitrary hit — variant-digit agreement wins,
                        // then longest material-core overlap; short tails stay ineligible
                        if (tail.Length >= 8)
                        {
                            var digitPart = System.Text.RegularExpressions.Regex.Match(tail, @"\d+[a-z]?$").Value;
                            string? bestScored = null; var bestScore = 0;
                            foreach (var mc in allMats)
                            {
                                var mstem = Path.GetFileNameWithoutExtension(mc).ToLowerInvariant();
                                if (!mstem.Contains(tail, StringComparison.OrdinalIgnoreCase)) continue;
                                if (arena && (mstem.Contains("aovmat") || mstem.Contains("_snow") || mstem.Contains("pattem"))) continue;
                                var score = mstem.Length;
                                // digit agreement: material carries the same trailing variant number
                                if (digitPart.Length > 0 && mstem.Contains(digitPart)) score += 100;
                                // exact tail-boundary match (not just substring of a longer word)
                                if (mstem.EndsWith(tail) || mstem.Contains(tail + "_")) score += 50;
                                if (score > bestScore) { bestScore = score; bestScored = mc; }
                            }
                            best = bestScored;
                        }
                    }
                }
            }
            if (best != null) { stemMatContainer[stem] = best; neededMatContainers.Add(best); }
        }

        // authentic prefab binding pass: for assets whose prefab container exists, resolve
        // material references through the externals CAB chain — the game's real per-slot
        // bindings, replacing the naming-convention guess wherever available.
        var stemMats = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        var childSlots = new Dictionary<string, Dictionary<string, string[]>>();
        try { EnsureCabMap(matDir); } catch { }
        foreach (var stem in byStem.Keys)
        {
            if (pipeline.shadowOnly.Contains(stem)) continue;
            // Older installations can still use the same mesh from the mine cart track.
            var nestedBox = arena && stem == "chap01_prop_minebox_03_lod0";
            var pc = nestedBox
                ? "assets/asbres/stages/originalrespos/interactiveprop/chapter01/chap01_gameplayprop_minetramcar_01/chap01_gameplayprop_minetramcar_track_split_three_01_lod0.prefab"
                : prefabDirP + stem + ".prefab";
            if (!index.TryGet(pc, out _, out _)) continue;
            try
            {
                var pitems = index.Prefix(pc).Select(e => (e.block, e.offset)).Distinct().ToList();
                var pre = loader.Load(pitems);
                var needed = new HashSet<(string block, long offset)>();
                foreach (var pf in pre.assetsFileList)
                {
                    if (pf.m_Externals == null) continue;
                    foreach (var ext in pf.m_Externals)
                    {
                        var mm5 = System.Text.RegularExpressions.Regex.Match(ext.pathName ?? "", @"CAB-([0-9a-f]{32})");
                        if (!mm5.Success) continue;
                        var cont = CabLookup(mm5.Groups[1].Value);
                        if (cont != null && cont.EndsWith(".mat") && index.TryGet(cont, out var mb2, out var mo2)) needed.Add((mb2, mo2));
                    }
                }
                if (needed.Count == 0) continue;
                if (nestedBox)
                    foreach (var item in index.Prefix(byStem[stem])) needed.Add((item.block, item.offset));
                var am5 = loader.Load(pitems.Concat(needed).Distinct().ToList());
                // best renderer = most material slots among GameObjects
                GameObject? bestGo = null;
                foreach (var f5 in am5.assetsFileList)
                    foreach (var go in f5.Objects.OfType<GameObject>())
                    {
                        if (go.m_MeshRenderer == null) continue;
                        // One prefab bundle may contain unrelated renderers. Do not bind
                        // the largest sibling's materials to an arena mesh.
                        if (nestedBox)
                        {
                            if (go.m_MeshFilter == null || !go.m_MeshFilter.m_Mesh.TryGet(out var mesh) ||
                                !mesh.m_Name.Equals(CoreOf(stem), StringComparison.OrdinalIgnoreCase) ||
                                go.m_MeshRenderer.m_Materials.Count != 2) continue;
                        }
                        else if (arena && !CoreOf(go.m_Name.ToLowerInvariant()).Equals(CoreOf(stem), StringComparison.OrdinalIgnoreCase)) continue;
                        if (bestGo == null || go.m_MeshRenderer.m_Materials.Count > bestGo.m_MeshRenderer!.m_Materials.Count)
                            bestGo = go;
                    }
                if (bestGo == null) continue;
                var slots = new List<string>();
                var anyResolved = false;
                foreach (var pp in bestGo.m_MeshRenderer!.m_Materials)
                {
                    if (pp.TryGet<Material>(out var m5))
                    {
                        slots.Add(m5.m_Name);
                        anyResolved = true;
                        // register the material container for serialization: find it in the map by reverse scan
                        // (the material object's own container was already in `needed`; just add all of them)
                    }
                    else slots.Add("");
                }
                if (!anyResolved) continue;
                if (nestedBox)
                {
                    if (slots.Any(string.IsNullOrEmpty)) continue;
                    bindingEvidence[stem] = new { prefab = pc, node = bestGo.m_Name,
                        meshPathId = bestGo.m_MeshFilter.m_Mesh.m_PathID.ToString(), slots };
                }
                // The original combined cinema FBX also contains a back panel.
                // Its renderer does not share the frame's four materials.
                if (arena && stem == "chap01_bdc_cinema_monitor_01_lod0")
                {
                    foreach (var child in bestGo.assetsFile.Objects.OfType<GameObject>())
                    {
                        if (child.m_MeshRenderer == null || !child.m_Name.EndsWith("_TrivisionBillboard")) continue;
                        var refs = child.m_MeshRenderer.m_Materials;
                        if (refs.Count == 1 && refs[0].TryGet<Material>(out var screen))
                            childSlots[stem] = new() { [child.m_Name] = new[] { screen.m_Name } };
                    }
                }
                stemMats[stem] = slots;
                foreach (var n5 in needed)
                {
                    // material containers resolved via CAB — make sure they are serialized:
                    // resolve back to container paths through the same lookup used above
                }
                // resolved material containers join the serialization set
                foreach (var pf2 in pre.assetsFileList)
                {
                    if (pf2.m_Externals == null) continue;
                    foreach (var ext in pf2.m_Externals)
                    {
                        var mm6 = System.Text.RegularExpressions.Regex.Match(ext.pathName ?? "", @"CAB-([0-9a-f]{32})");
                        if (!mm6.Success) continue;
                        var cont2 = CabLookup(mm6.Groups[1].Value);
                        if (cont2 != null && cont2.EndsWith(".mat")) neededMatContainers.Add(cont2);
                    }
                }
            }
            catch { }
        }

        // load matched materials into a fresh shared manager (meshes already converted)
        var matBundles = new List<(string block, long offset)>();
        foreach (var mc in neededMatContainers)
            foreach (var e in index.Prefix(mc)) matBundles.Add((e.block, e.offset));
        var layMats = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        var missingReflections = new HashSet<string>();
        var texNamesNeeded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (matBundles.Count > 0)
        {
            // authentic texture resolution: material files reference texture containers
            // through the same externals CAB chain — scan, resolve via the texture map,
            // and load them into the shared manager so texture PPtrs resolve for real.
            try { EnsureCabMap(texDir); } catch { }
            foreach (var ch in pipeline.chapters) EnsureCabMap(LayoutPipeline.Dependencies(ch) + "texture/");
            foreach (var (stem,prefab) in pipeline.prefabs)
            {
                if (prefab.projectionError != null) projectionErrors[stem] = prefab.projectionError;
                foreach (var track in prefab.projections)
                {
                    try
                    {
                        // Film masks live outside the chapter texture directory.
                        EnsureCabMap("assets/asbres/posteffectstack/_dependencies/texture/");
                        var control = Projection.Export(track,index,loader,CabLookup,StoreBlob);
                        if (!projections.ContainsKey(stem)) projections[stem] = new();
                        projections[stem][track.node] = control;
                    }
                    catch (Exception ex) { projectionErrors[stem] = ex.Message; }
                }
            }
            var preAm = sceneAssembler.LoadShared(matBundles);
            var texNeeded = new HashSet<(string block, long offset)>();
            // Effect textures live in shared bundles. Some older PPtrs have no
            // live index entry, so check the exact CAB and PathID in the full map.
            var checkedEffects = new HashSet<(string,long)>();
            foreach (var mat in preAm.assetsFileList.SelectMany(f => f.Objects).OfType<Material>())
            {
                if (!mat.m_SavedProperties.m_Colors.Any(k => k.Key == "_MainSpeed")) continue;
                EnsureCabMap("assets/asbres/effects/eff_texture/special/noise/");
                EnsureCabMap("assets/asbres/effects/eff_texture/special/distortion/");
                foreach (var te in mat.m_SavedProperties.m_TexEnvs)
                {
                    var t = te.Value.m_Texture;
                    if (t.m_FileID <= 0 || t.m_PathID == 0) continue;
                    var ext = mat.assetsFile.m_Externals[t.m_FileID-1];
                    var cab = System.Text.RegularExpressions.Regex.Match(ext.pathName, @"CAB-([0-9a-f]{32})").Groups[1].Value;
                    if (!checkedEffects.Add((cab,t.m_PathID))) continue;
                    var key = CabLookup(cab);
                    if (key != null && index.TryGet(key,out var block,out var offset)) texNeeded.Add((block,offset));
                    else if (FullMapLookup.FindTexture(fullMap,t.m_PathID,cab,loader) is {} hit)
                        texNeeded.Add((hit.block,hit.offset));
                }
            }
            foreach (var mf in preAm.assetsFileList)
            {
                if (mf.m_Externals == null) continue;
                foreach (var ext in mf.m_Externals)
                {
                    var mm7 = System.Text.RegularExpressions.Regex.Match(ext.pathName ?? "", @"CAB-([0-9a-f]{32})");
                    if (!mm7.Success) continue;
                    var tcont = CabLookup(mm7.Groups[1].Value);
                    if (tcont != null && tcont.Contains("/texture/", StringComparison.OrdinalIgnoreCase)
                        && index.TryGet(tcont, out var tb, out var to)) texNeeded.Add((tb, to));
                }
            }
            var matShared = sceneAssembler.LoadShared(matBundles.Concat(texNeeded).Distinct().ToList());
            var matObjs = matShared.assetsFileList.SelectMany(f => f.Objects).OfType<Material>().ToList();
            var reflectionRefs = new Dictionary<Material,(string cab,long id)>();
            foreach (var m in matObjs)
            foreach (var te in m.m_SavedProperties.m_TexEnvs)
            {
                var ptr = te.Value.m_Texture;
                if (te.Key != "_ReflectionCube" || ptr.m_PathID == 0 || ptr.m_FileID <= 0) continue;
                var cab = Path.GetFileName(m.assetsFile.m_Externals[ptr.m_FileID-1].pathName);
                reflectionRefs[m] = (cab,ptr.m_PathID);
            }
            var reflections = loader.ReflectionCubes(index,pipeline.chapters,reflectionRefs.Values,StoreBlob);
            // texture names referenced: read raw texture refs by name from texenvs where resolvable by name
            foreach (var m in matObjs)
                foreach (var te in m.m_SavedProperties.m_TexEnvs)
                    texNamesNeeded.Add(te.Key);
            // texture containers matched by material stem: <mcore>_pack* textures share the family stem
            var texBundles = new List<(string block, long offset)>();
            var texWanted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            // A template may only share a mask if all its placements agree.
            var maskPaths = placements.GroupBy(p => p.stem)
                .Where(g => assetsOut.ContainsKey(g.Key) && !string.IsNullOrWhiteSpace(g.First().terrainTexPath)
                    && g.All(p => p.terrainTexPath == g.First().terrainTexPath))
                .ToDictionary(g => g.Key, g => "assets/asbres/" + g.First().terrainTexPath.Replace('\\','/').ToLowerInvariant());
            foreach (var path in maskPaths.Values.Distinct())
                foreach (var te in index.Prefix(path))
                    if (te.container == path || Path.ChangeExtension(te.container,null) == path) texWanted.Add(te.container);
            foreach (var mc in neededMatContainers)
            {
                var mstem = Path.GetFileNameWithoutExtension(mc).ToLowerInvariant();
                var mcore = mstem.StartsWith("m_") ? mstem[2..] : mstem;
                foreach (var te in index.Prefix(texDir + mcore))
                    texWanted.Add(te.container);
            }
            foreach (var tc in texWanted)
                foreach (var e in index.Prefix(tc)) texBundles.Add((e.block, e.offset));
            var allTexObjs = new Dictionary<string, Texture2D>(StringComparer.OrdinalIgnoreCase);
            if (texBundles.Count > 0)
            {
                var texShared = sceneAssembler.LoadShared(texBundles);
                foreach (var t in texShared.assetsFileList.SelectMany(f => f.Objects).OfType<Texture2D>())
                    allTexObjs.TryAdd(t.m_Name, t);
            }
            // also textures already referenced inside material manager externals may resolve by name
            foreach (var m in matShared.assetsFileList.SelectMany(f => f.Objects).OfType<Texture2D>())
                allTexObjs.TryAdd(m.m_Name, m);

            var texBlobCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string? TexBlob(string? name)
            {
                if (string.IsNullOrEmpty(name) || !allTexObjs.TryGetValue(name, out var t)) return null;
                if (texBlobCache.TryGetValue(name, out var h)) return h;
                h = StoreBlob(Serializers.SerializeTexture(t));
                texBlobCache[name] = h;
                return h;
            }
            foreach (var (stem,path) in maskPaths)
            {
                var name = Path.GetFileNameWithoutExtension(path);
                if (TexBlob(name) is string hash)
                    terrainMasks[stem] = new { url = "/srd/blob/" + hash, type = "texture", name };
            }
            foreach (var m in matObjs)
            {
                var entry = new Dictionary<string, object>();
                var priority = new Dictionary<string, int>();
                if (reflectionRefs.TryGetValue(m,out var reference))
                {
                    if (reflections.TryGetValue(reference,out var cube)) entry["reflectioncube"] = cube;
                    else missingReflections.Add(m.m_Name);
                }
                foreach (var te in m.m_SavedProperties.m_TexEnvs)
                {
                    if (te.Key == "_ReflectionCube") continue;
                    // texture object refs usually don't resolve cross-bundle here; match by env key heuristics
                    string? tname = null;
                    if (te.Value.m_Texture.TryGet<Texture2D>(out var tref)) tname = tref.m_Name;
                    else
                    {
                        if (te.Key.StartsWith("_Terrain", StringComparison.OrdinalIgnoreCase)) continue;
                        // fallback: guess texture name from material family + env key suffix
                        var mstem = m.m_Name.ToLowerInvariant();
                        var mcore = mstem.StartsWith("m_") ? mstem[2..] : mstem;
                        var key = te.Key.ToLowerInvariant();
                        if (key.Contains("albedo") || key.Contains("maintex") || key.Contains("basemap")) tname = mcore + "_packalbedometal";
                        else if (key.Contains("normal")) tname = mcore + "_packnormalsmooth";
                    }
                    var h = TexBlob(tname);
                    if (h == null) continue;
                    var key2 = te.Key.ToLowerInvariant();
                    var slot = key2 == "_terrainpackalbedometallic" ? "terrainMap"
                        : key2 == "_terrainpacknormalsmoothness" ? "terrainNormal"
                        : key2.Contains("albedo") || key2 is "_maintex" or "_basemap" ? "map"
                        : key2.Contains("normal") ? "normal" : key2.TrimStart('_');
                    // Preserve the primary PBR pair even if snow/detail is serialized last.
                    var overlay = key2.Contains("snow") || key2.Contains("detail") ||
                        tname!.Contains("_Grd_Snow_", StringComparison.OrdinalIgnoreCase);
                    if (overlay && (slot == "map" || slot == "normal")) continue;
                    var score = key2 is "_packalbedometal" or "_packnormalsmooth" or "_packalbedometalmap" or "_packnormalsmoothmap" ? 3 :
                        key2.EndsWith("2") || key2.EndsWith("3") ? 1 : 2;
                    if (priority.GetValueOrDefault(slot) >= score) continue;
                    priority[slot] = score;
                    entry[slot] = new { url = "/srd/blob/" + h, type = "texture", name = tname, property = te.Key,
                        scale = new[] { te.Value.m_Scale.X, te.Value.m_Scale.Y },
                        offset = new[] { te.Value.m_Offset.X, te.Value.m_Offset.Y } };
                }
                var colors = new Dictionary<string, object>();
                foreach (var c in m.m_SavedProperties.m_Colors) colors[c.Key] = new[] { c.Value.R, c.Value.G, c.Value.B, c.Value.A };
                var floats = new Dictionary<string, object>();
                foreach (var f2 in m.m_SavedProperties.m_Floats) floats[f2.Key] = f2.Value;
                entry["colors"] = colors;
                entry["floats"] = floats;
                layMats[m.m_Name] = entry;
            }
        }

        // per-asset material binding: container stem -> material m_Name, written into assets
        if (stemMatContainer.Count > 0 && layMats.Count > 0)
        {
            var containerMatName = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var mc in neededMatContainers)
            {
                var cstem = Path.GetFileNameWithoutExtension(mc);
                // material names mirror container stems (case-insensitive); find in serialized set
                var found = layMats.Keys.FirstOrDefault(k => string.Equals(k, cstem, StringComparison.OrdinalIgnoreCase)
                    || string.Equals("m_" + k, cstem, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(k, cstem.StartsWith("m_") ? cstem[2..] : cstem, StringComparison.OrdinalIgnoreCase));
                if (found != null) containerMatName[mc] = found;
            }
            foreach (var kv in stemMatContainer)
            {
                if (!containerMatName.TryGetValue(kv.Value, out var mname)) continue;
                if (!assetsOut.TryGetValue(kv.Key, out var existing)) continue;
                var e = (dynamic)existing;
                assetsOut[kv.Key] = new { mesh = e.mesh, container = e.container, mat = mname };
            }
            // authentic per-slot bindings override everything where present
            foreach (var kv in stemMats)
            {
                if (!assetsOut.TryGetValue(kv.Key, out var existing)) continue;
                var e = (dynamic)existing;
                var fallback = ((string?)null);
                try { fallback = (string?)e.GetType().GetProperty("mat")?.GetValue(e); } catch { }
                assetsOut[kv.Key] = new { mesh = e.mesh, container = e.container, mat = fallback, mats = kv.Value.ToArray(), childSlots = childSlots.GetValueOrDefault(kv.Key) };
            }
        }

        var manifest = new
        {
            format = "srd/1",
            type = "layout",
            scene = id,
            chapter, mirrored = true, layoutSource = preview == null ? "blocks" : "module",
            materials = layMats,
            assets = assetsOut,
            instances,
            lift,
            bindingEvidence,
            terrainMasks,
            environmentLights = StageLights.Load(index,loader,blocks,stageFile),
            projections,
            preload = preload.Distinct().ToArray(),
            stats = new
            {
                placements = placements.Count,
                uniqueAssets = assetsOut.Count,
                resolvedPrefabs = pipeline.prefabs.Count,
                colliderReferences = pipeline.colliders.Count,
                shadowOnly = pipeline.shadowOnly.Count, distantModels = pipeline.distant.Count,
                missingMaps = layMats.Where(m => m.Value is Dictionary<string,object> entry && !entry.ContainsKey("map"))
                    .Select(m=>m.Key).ToArray(),
                unresolvedReasons, bindingErrors, projectionErrors, missingReflections,
                unresolved = unresolved.Count,
                convertErrors = convErrors.Count,
                skipped,
                unresolvedList = unresolved.Take(30).ToArray(),
                errorList = convErrors.Take(20).ToArray(),
            },
            timing = new { totalMs = sw.ElapsedMilliseconds },
        };
        var json = JsonSerializer.Serialize(manifest);
        try { File.WriteAllText(cacheFile, json); } catch { }
        return Results.Text(json, "application/json");
    }
    catch (Exception ex)
    {
        return Results.Json(new { error = ex.Message, type = ex.GetType().Name }, statusCode: 500);
    }
});

// copy vendored layout jsons next to the executable on build; see csproj LayoutContent
app.MapGet("/srd/scene/{id}", (string id) =>
{
    if (!SceneCatalog.Valid(id)) return Results.BadRequest();
    if (id != "m305")
    {
        var scene = catalog.Lookup(id);
        return scene == null ? Results.NotFound() : Results.Json(catalog.Scene(id,scene));
    }
    var sceneCache = Path.Combine(cacheDir, "manifest_scene_" + id + ".json");
    if (File.Exists(sceneCache))
    {
        Bump("manifest.hits");
        return Results.Text(File.ReadAllText(sceneCache), "application/json");
    }
    try
    {
        object manifest;
        if (id == "m305")
        {
            manifest = AssembleScene(index, sceneAssembler, cacheDir, id, "搏击竞技场",
                stem => stem.Contains("_m305", StringComparison.OrdinalIgnoreCase),
                stem => stem.Contains("_m305", StringComparison.OrdinalIgnoreCase),
                stem => stem.Contains("_m305", StringComparison.OrdinalIgnoreCase),
                new float[] { -1, 6, 24 },
                stem => "Arena");
        }
        else return Results.Json(new { error = "unknown scene " + id }, statusCode: 404);
        var sceneJson = JsonSerializer.Serialize(manifest);
        try { File.WriteAllText(sceneCache, sceneJson); } catch { }
        return Results.Text(sceneJson, "application/json");
    }
    catch (Exception ex)
    {
        return Results.Json(new { error = ex.Message, type = ex.GetType().Name }, statusCode: 500);
    }
});

app.MapGet("/srd/scene/museum", () =>
{
    var swTotal = System.Diagnostics.Stopwatch.StartNew();
    var sceneCache = Path.Combine(cacheDir, "manifest_scene_museum.json");
    if (File.Exists(sceneCache))
    {
        Bump("manifest.hits");
        return Results.Text(File.ReadAllText(sceneCache), "application/json");
    }
    try
    {
        const string modelPrefix = "assets/asbres/stages/originalrespos/chapter01/_dependencies/model/chap01_int_museum_01_";
        const string matPrefix = "assets/asbres/stages/originalrespos/chapter01/_dependencies/material/m_chap01_int_museum";
        const string texPrefix = "assets/asbres/stages/originalrespos/chapter01/_dependencies/texture/chap01_int_museum";

        // single-pass: load ALL museum bundles into one shared manager so cross-refs resolve
        var allBundles = new List<(string block, long offset)>();
        foreach (var prefix in new[] { modelPrefix, matPrefix, texPrefix })
            foreach (var e in index.Prefix(prefix))
                allBundles.Add((e.block, e.offset));
        var shared = sceneAssembler.LoadShared(allBundles);
        var sharedObjects = shared.assetsFileList.SelectMany(f => f.Objects).ToList();
        var materials = sharedObjects.OfType<Material>()
            .GroupBy(m => m.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var textures = sharedObjects.OfType<Texture2D>()
            .GroupBy(t => t.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var texCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string? TexUrl(string? name)
        {
            if (string.IsNullOrEmpty(name)) return null;
            if (!textures.TryGetValue(name, out var t)) return null;
            if (texCache.TryGetValue(name, out var h)) return h;
            h = StoreBlob(Serializers.SerializeTexture(t));
            texCache[name] = h;
            return h;
        }
        object? TexRef(string? name)
        {
            var h = TexUrl(name);
            return h == null ? null : new { url = "/srd/blob/" + h, type = "texture" };
        }

        // serialize material params keyed by real names
        var matsOut = new Dictionary<string, object>();
        foreach (var kv in materials)
        {
            var mat = kv.Value;
            var entry = new Dictionary<string, object>();
            foreach (var texEnv in mat.m_SavedProperties.m_TexEnvs)
            {
                if (!texEnv.Value.m_Texture.TryGet<Texture2D>(out var t)) continue;
                var r = TexRef(t.m_Name);
                if (r == null) continue;
                var key = texEnv.Key.ToLowerInvariant();
                if (key.Contains("albedo") || key == "_maintex" || key == "_basemap") entry["map"] = r;
                else if (key.Contains("normal")) entry["normal"] = r;
                else entry[key.TrimStart('_')] = r;
            }
            var colors = new Dictionary<string, object>();
            foreach (var c in mat.m_SavedProperties.m_Colors) colors[c.Key] = new[] { c.Value.R, c.Value.G, c.Value.B, c.Value.A };
            var floats = new Dictionary<string, object>();
            foreach (var f in mat.m_SavedProperties.m_Floats) floats[f.Key] = f.Value;
            entry["colors"] = colors;
            entry["floats"] = floats;
            matsOut[kv.Key] = entry;
        }

        // every museum model container -> one part
        var parts = new List<object>();
        var preload = new List<string>();
        foreach (var e in index.Prefix(modelPrefix))
        {
            var file = e.container.Split('/').Last();
            var stem = file.EndsWith(".fbx") ? file[..^4] : file;
            bool collider = stem.Contains("collider", StringComparison.OrdinalIgnoreCase);
            byte[] meshBytes;
            try
            {
                // find the GameObjects belonging to this container's serialized file by matching objects
                // whose assets file contains the container name — fallback: convert each MeshRenderer root once
                var conv = ConvertOneInShared(shared, stem);
                if (conv == null) { parts.Add(new { name = stem, error = "no converter" }); continue; }
                meshBytes = Serializers.SerializeModel(conv);
            }
            catch (Exception ex)
            {
                parts.Add(new { name = stem, error = ex.Message });
                continue;
            }
            var hash = StoreBlob(meshBytes);
            var url = "/srd/blob/" + hash;
            preload.Add(url);
            // room key from filename: chap01_int_museum_01_{room}_...
            var rest = stem["chap01_int_museum_01_".Length..];
            string room = rest.StartsWith("lobby_01") ? "Lobby_01"
                : rest.StartsWith("lobby_02") ? "Lobby_02"
                : rest.StartsWith("backroom") ? "BackRoom"
                : rest.StartsWith("corridor") ? "Corridor"
                : rest.StartsWith("showroom") ? "ShowRoom"
                : rest.StartsWith("storageroom") ? "StorageRoom"
                : rest.StartsWith("repairroom") ? "RepairRoom"
                : "Misc";
            parts.Add(new { name = stem, mesh = url, room, collider });
        }

        var manifest = new
        {
            name = "博物馆",
            format = "srd/1",
            type = "scene",
            spawn = new[] { 4.3, 1, -6.5 },
            materials = matsOut,
            parts,
            preload = preload.Distinct().ToArray(),
            timing = new { totalMs = swTotal.ElapsedMilliseconds },
        };
        var sceneJson = JsonSerializer.Serialize(manifest);
        try { File.WriteAllText(sceneCache, sceneJson); } catch { }
        return Results.Text(sceneJson, "application/json");
    }
    catch (Exception ex)
    {
        return Results.Json(new { error = ex.Message, type = ex.GetType().Name }, statusCode: 500);
    }
});

// Convert one scene piece inside the shared manager: locate the MeshRenderer whose
// containing serialized file matches the container stem, walk to hierarchy root, convert.
static ModelConverter? ConvertOneInShared(AssetsManager shared, string stem)
{
    foreach (var file in shared.assetsFileList)
    {
        foreach (var obj in file.Objects)
        {
            if (obj is not MeshRenderer mr) continue;
            if (!mr.m_GameObject.TryGet(out var go)) continue;
            // exact-name match first (container stem mirrors the root GameObject name);
            // substring fallback caused e.g. floor container binding to Floor_02 instead.
            var path = go.m_Name ?? "";
            if (!string.Equals(path, stem, StringComparison.OrdinalIgnoreCase)) continue;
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
                game = shared.Game,
                collectAnimations = false,
                exportMaterials = true,
                materials = new HashSet<Material>(),
                uvs = Enumerable.Range(0, 8).ToDictionary(i => $"UV{i}", i => (true, 0)),
                texs = new Dictionary<string, int>(),
            };
            return new ModelConverter(go, options);
        }
    }
    return null;
}


app.MapGet("/srd/debug/scenemats", () =>
{
    try
    {
        const string modelPrefix = "assets/asbres/stages/originalrespos/chapter01/_dependencies/model/chap01_int_museum_01_";
        const string matPrefix = "assets/asbres/stages/originalrespos/chapter01/_dependencies/material/m_chap01_int_museum";
        var allBundles = new List<(string block, long offset)>();
        foreach (var e in index.Prefix(modelPrefix)) allBundles.Add((e.block, e.offset));
        foreach (var e in index.Prefix(matPrefix)) allBundles.Add((e.block, e.offset));
        var shared = sceneAssembler.LoadShared(allBundles);
        var report = new List<object>();
        foreach (var file in shared.assetsFileList)
        {
            foreach (var obj in file.Objects)
            {
                if (obj is not MeshRenderer mr) continue;
                if (!mr.m_GameObject.TryGet(out var go)) continue;
                if (!go.m_Name.Contains("BackRoom_01a", StringComparison.OrdinalIgnoreCase)) continue;
                var mats = new List<object>();
                foreach (var pp in mr.m_Materials)
                {
                    var got = pp.TryGet<Material>(out var m);
                    mats.Add(new { fileId = pp.m_FileID, pathId = pp.m_PathID, resolved = got, name = got ? m.m_Name : null });
                }
                report.Add(new
                {
                    go = go.m_Name,
                    fileName = file.fileName,
                    matCount = mr.m_Materials.Count,
                    mats,
                });
                if (report.Count >= 3) return Results.Json(new { report, filesInManager = shared.assetsFileList.Count });
            }
        }
        return Results.Json(new { report, filesInManager = shared.assetsFileList.Count });
    }
    catch (Exception ex) { return Results.Json(new { error = ex.Message }, statusCode: 500); }
});

app.Run();
