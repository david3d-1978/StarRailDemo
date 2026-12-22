using AnimeStudio;

namespace SrData;

public static class Serializers
{
    // ---- model: frame tree + meshes + skinning ----
    public static byte[] SerializeModel(ModelConverter model, bool includeMaskUV = false,
        IReadOnlyDictionary<string,string[]> rendererSlots = null)
    {
        var w = new SrdWriter("mesh");

        var nodes = new List<Dictionary<string, object>>();
        var nodeIndex = new Dictionary<ImportedFrame, int>();
        void Visit(ImportedFrame f, int parent)
        {
            int idx = nodes.Count;
            nodeIndex[f] = idx;
            nodes.Add(new Dictionary<string, object>
            {
                ["name"] = f.Name,
                ["parent"] = parent,
                ["pos"] = new[] { f.LocalPosition.X, f.LocalPosition.Y, f.LocalPosition.Z },
                ["rot"] = new[] { f.LocalRotation.X, f.LocalRotation.Y, f.LocalRotation.Z, f.LocalRotation.W },
                ["scale"] = new[] { f.LocalScale.X, f.LocalScale.Y, f.LocalScale.Z },
            });
            for (int i = 0; i < f.Count; i++) Visit(f[i], idx);
        }
        Visit(model.RootFrame, -1);

        var pathIndex = new Dictionary<string, int>();
        foreach (var kv in nodeIndex)
            pathIndex[kv.Key.Path] = kv.Value;

        var meshArr = new List<Dictionary<string, object>>();
        foreach (var im in model.MeshList)
        {
            int vcount = im.VertexList.Count;
            bool skinned = im.BoneList is { Count: > 0 };
            bool tan = im.hasTangent;
            bool maskUV = includeMaskUV && im.hasUV[1];
            var slots = rendererSlots?.GetValueOrDefault(im.Path);
            bool color = im.hasColor && slots != null;

            int stride = 32 + (maskUV ? 8 : 0) + (tan ? 16 : 0) + (skinned ? 20 : 0) + (color ? 4 : 0);
            var vb = new byte[vcount * stride];
            var attrs = new Dictionary<string, object>
            {
                ["position"] = new Dictionary<string, object> { ["off"] = 0, ["format"] = "f32x3" },
                ["normal"] = new Dictionary<string, object> { ["off"] = 12, ["format"] = "f32x3" },
                ["uv0"] = new Dictionary<string, object> { ["off"] = 24, ["format"] = "f32x2" },
            };
            int cursor = 32;
            if (maskUV)
            {
                attrs["uv1"] = new Dictionary<string, object> { ["off"] = cursor, ["format"] = "f32x2" };
                cursor += 8;
            }
            if (tan) { attrs["tangent"] = new Dictionary<string, object> { ["off"] = cursor, ["format"] = "f32x4" }; cursor += 16; }
            if (skinned)
            {
                attrs["skinIndex"] = new Dictionary<string, object> { ["off"] = cursor, ["format"] = "u8x4" }; cursor += 4;
                attrs["skinWeight"] = new Dictionary<string, object> { ["off"] = cursor, ["format"] = "f32x4" }; cursor += 16;
            }
            if (color) attrs["color"] = new { off = cursor, format = "unorm8x4" };
            for (int i = 0; i < vcount; i++)
            {
                var v = im.VertexList[i];
                int b = i * stride;
                void F3(float x, float y, float z, int o)
                {
                    BitConverter.GetBytes(x).CopyTo(vb, b + o);
                    BitConverter.GetBytes(y).CopyTo(vb, b + o + 4);
                    BitConverter.GetBytes(z).CopyTo(vb, b + o + 8);
                }
                F3(v.Vertex.X, v.Vertex.Y, v.Vertex.Z, 0);
                if (color)
                {
                    static byte Pack(float f) => (byte)Math.Clamp(MathF.Round(f*255),0,255);
                    vb[b+cursor] = Pack(v.Color.R);
                    vb[b+cursor+1] = Pack(v.Color.G);
                    vb[b+cursor+2] = Pack(v.Color.B);
                    vb[b+cursor+3] = Pack(v.Color.A);
                }
                var nrm = im.hasNormal ? v.Normal : new Vector3(0, 1, 0);
                F3(nrm.X, nrm.Y, nrm.Z, 12);
                var uv = v.UV[0] ?? new float[2];
                BitConverter.GetBytes(uv[0]).CopyTo(vb, b + 24);
                BitConverter.GetBytes(uv.Length > 1 ? uv[1] : 0f).CopyTo(vb, b + 28);
                int c = 32;
                if (maskUV)
                {
                    var uv1 = v.UV[1];
                    BitConverter.GetBytes(uv1[0]).CopyTo(vb, b + c);
                    BitConverter.GetBytes(uv1[1]).CopyTo(vb, b + c + 4);
                    c += 8;
                }
                if (tan)
                {
                    var tg = tan ? v.Tangent : new Vector4(1, 0, 0, 1);
                    BitConverter.GetBytes(tg.X).CopyTo(vb, b + c);
                    BitConverter.GetBytes(tg.Y).CopyTo(vb, b + c + 4);
                    BitConverter.GetBytes(tg.Z).CopyTo(vb, b + c + 8);
                    BitConverter.GetBytes(tg.W).CopyTo(vb, b + c + 12);
                    c += 16;
                }
                if (skinned)
                {
                    for (int k = 0; k < 4; k++) vb[b + c + k] = (byte)(v.BoneIndices?[k] ?? 0);
                    c += 4;
                    for (int k = 0; k < 4; k++) BitConverter.GetBytes(v.Weights?[k] ?? 0f).CopyTo(vb, b + c + k * 4);
                }
            }

            var indices = new List<uint>();
            var subs = new List<Dictionary<string, object>>();
            foreach (var sm in im.SubmeshList)
            {
                int first = indices.Count;
                foreach (var face in sm.FaceList)
                {
                    indices.Add((uint)(face.VertexIndices[0] + sm.BaseVertex));
                    indices.Add((uint)(face.VertexIndices[1] + sm.BaseVertex));
                    indices.Add((uint)(face.VertexIndices[2] + sm.BaseVertex));
                }
                subs.Add(new Dictionary<string, object>
                {
                    ["material"] = sm.Material,
                    ["firstIndex"] = first,
                    ["indexCount"] = indices.Count - first,
                    ["baseVertex"] = 0,
                });
            }
            // Unity replays the last submesh for excess material passes.
            // Share its index range and keep the renderer's material order.
            if (slots != null)
                for (int i = subs.Count; i < slots.Length; i++)
                    subs.Add(new Dictionary<string,object>(subs[^1]) { ["material"] = slots[i] });
            var ib = new byte[indices.Count * 4];
            for (int i = 0; i < indices.Count; i++) BitConverter.GetBytes(indices[i]).CopyTo(ib, i * 4);

            var entry = new Dictionary<string, object>
            {
                ["name"] = im.Path.Split('/').Last(),
                ["path"] = im.Path,
                ["node"] = pathIndex.TryGetValue(im.Path, out var ni) ? ni : -1,
                ["skinned"] = skinned,
                ["vb"] = w.AddBuffer(vb),
                ["ib"] = w.AddBuffer(ib),
                ["stride"] = stride,
                ["attrs"] = attrs,
                ["submeshes"] = subs,
                ["vertexCount"] = vcount,
            };
            if (skinned)
            {
                var boneIdx = new List<int>();
                var bind = new byte[im.BoneList!.Count * 64];
                for (int bi = 0; bi < im.BoneList.Count; bi++)
                {
                    var bone = im.BoneList[bi];
                    boneIdx.Add(pathIndex.TryGetValue(bone.Path ?? "", out var bni) ? bni : -1);
                    var m = bone.Matrix;
                    // AnimeStudio matrices are row-vector (translation in row 3); three.js wants column-vector column-major — transpose while writing
                    for (int col = 0; col < 4; col++)
                        for (int r = 0; r < 4; r++)
                            BitConverter.GetBytes(m[col, r]).CopyTo(bind, bi * 64 + (col * 4 + r) * 4);
                }
                entry["bones"] = boneIdx;
                entry["bindposes"] = w.AddBuffer(bind);
            }
            meshArr.Add(entry);
        }
        w.Header["nodes"] = nodes;
        w.Header["meshes"] = meshArr;
        return w.Finish();
    }

    // ---- texture: raw compressed block passthrough ----
    public static byte[] SerializeTexture(Texture2D tex, int faces = 1)
    {
        var w = new SrdWriter("texture");
        var raw = tex.image_data.GetData();
        string fmt = tex.m_TextureFormat switch
        {
            TextureFormat.BC7 => "bc7",
            TextureFormat.BC6H => "bc6h",
            TextureFormat.BC5 => "bc5",
            TextureFormat.BC4 => "bc4",
            TextureFormat.Alpha8 => "alpha8",
            TextureFormat.DXT1 => "bc1",
            TextureFormat.DXT5 => "bc3",
            TextureFormat.RGB24 => "rgb24",
            TextureFormat.RGBA32 => "rgba8",
            TextureFormat.ARGB32 => "rgba8",
            TextureFormat.RGBAHalf => "rgbahalf",
            TextureFormat.RGBA4444 => "rgba4",
            _ => "raw:" + (int)tex.m_TextureFormat,
        };
        w.Header["name"] = tex.m_Name;
        w.Header["width"] = tex.m_Width;
        w.Header["height"] = tex.m_Height;
        w.Header["format"] = fmt;
        // Unity stores a contiguous mip chain per face, mip 0 first.
        long bpp = tex.m_TextureFormat switch
        {
            TextureFormat.BC7 or TextureFormat.BC6H or TextureFormat.BC5 or TextureFormat.DXT5 => -16, // 16 bytes per 4x4 block
            TextureFormat.DXT1 or TextureFormat.BC4 => -8,
            TextureFormat.Alpha8 => 1,
            TextureFormat.RGB24 => 3,
            TextureFormat.RGBA32 or TextureFormat.ARGB32 => 4,
            TextureFormat.RGBAHalf => 8,
            TextureFormat.RGBA4444 => 2,
            _ => 0,
        };
        long mip0 = bpp < 0
            ? (long)Math.Max(1, (tex.m_Width + 3) / 4) * Math.Max(1, (tex.m_Height + 3) / 4) * (-bpp)
            : bpp > 0 ? (long)tex.m_Width * tex.m_Height * bpp : raw.Length;
        // Keep the full mip chain when present: mip filtering is what stops the
        // ground's dense tiling textures from shimmering while running.
        int mipCount = 1;
        if (bpp != 0 && mip0 > 0)
        {
            long total = 0;
            int mw = tex.m_Width, mh = tex.m_Height;
            while (mw >= 1 && mh >= 1)
            {
                long sz = bpp < 0
                    ? (long)Math.Max(1, (mw + 3) / 4) * Math.Max(1, (mh + 3) / 4) * (-bpp)
                    : (long)mw * mh * bpp;
                total += sz;
                mw /= 2; mh /= 2;
                mipCount++;
            }
            mipCount--;
            if (faces == 6)
            {
                if (raw.Length == mip0*faces) mipCount = 1;
                else if (raw.Length != total*faces) throw new InvalidDataException("Incomplete cubemap mip chain");
                w.Header["faces"] = faces;
            }
            else if (raw.Length >= total) raw = raw[..(int)total];
            else mipCount = 1;
            if (faces == 1 && mipCount == 1 && raw.Length > mip0) raw = raw[..(int)mip0];
        }
        w.Header["mipmaps"] = mipCount;
        w.Header["data"] = w.AddBuffer(raw);
        return w.Finish();
    }

    // ---- animation clip ----
    public static byte[] SerializeClip(ImportedKeyframedAnimation anim)
    {
        var w = new SrdWriter("clip");
        float duration = 0;
        var tracks = new List<Dictionary<string, object>>();
        foreach (var t in anim.TrackList)
        {
            if (t.Path == null) continue; // some rigs carry pathless float tracks
            void Add(string kind, List<float> times, List<float> values)
            {
                if (times.Count == 0) return;
                duration = Math.Max(duration, times[^1]);
                var tb = new byte[times.Count * 4];
                for (int i = 0; i < times.Count; i++) BitConverter.GetBytes(times[i]).CopyTo(tb, i * 4);
                var vb = new byte[values.Count * 4];
                for (int i = 0; i < values.Count; i++) BitConverter.GetBytes(values[i]).CopyTo(vb, i * 4);
                tracks.Add(new Dictionary<string, object>
                {
                    ["path"] = t.Path,
                    ["kind"] = kind,
                    ["count"] = times.Count,
                    ["times"] = w.AddBuffer(tb),
                    ["values"] = w.AddBuffer(vb),
                });
            }
            // retargeting fix: position tracks inside the main skeleton carry the donor
            // (body-type) rig's bone proportions, compressing the character while running.
            // Rotations are proportion-agnostic, so drop translations for every bone under
            // Root_M — the root keeps its own (root motion + vertical bobbing).
            var skipPos = t.Path.Contains("/Main/Root_M/");
            var times = new List<float>(); var vals = new List<float>();
            if (!skipPos) foreach (var k in t.Translations ?? new()) { times.Add(k.time); vals.Add(k.value.X); vals.Add(k.value.Y); vals.Add(k.value.Z); }
            Add("pos", times, vals);
            times = new List<float>(); vals = new List<float>();
            foreach (var k in t.Rotations ?? new()) { times.Add(k.time); vals.Add(k.value.X); vals.Add(k.value.Y); vals.Add(k.value.Z); vals.Add(k.value.W); }
            Add("rot", times, vals);
            times = new List<float>(); vals = new List<float>();
            foreach (var k in t.Scalings ?? new()) { times.Add(k.time); vals.Add(k.value.X); vals.Add(k.value.Y); vals.Add(k.value.Z); }
            Add("scale", times, vals);
        }
        w.Header["name"] = anim.Name;
        w.Header["duration"] = duration;
        w.Header["sampleRate"] = anim.SampleRate;
        w.Header["tracks"] = tracks;
        return w.Finish();
    }
}
