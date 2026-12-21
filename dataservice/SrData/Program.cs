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
        return Results.Json(new { error = ex.Message, type = ex.GetType().Name }, statusCode: 500);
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
