using System.Buffers.Binary;
using System.Text.RegularExpressions;
using MessagePack;

namespace SrData;

// Optional fallback when sr_index.bin's live-block filter has omitted an
// external mesh. Scan for its exact 64-bit PathID, then decode only candidate
// seven-field records. Never use paths from the map to open files.
internal static class FullMapLookup
{
    public record Hit(string container, string block, long offset);

    public static Hit FindMesh(string map, long id, string cab, BundleLoader loader)
        => Find(map,id,cab,loader,43);

    public static Hit FindTexture(string map, long id, string cab, BundleLoader loader)
        => Find(map,id,cab,loader,28);

    static Hit Find(string map, long id, string cab, BundleLoader loader, int classId)
    {
        if (id == 0 || cab.Length != 32 || !File.Exists(map)) return null;
        Span<byte> needle = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(needle, id);
        using var stream = new FileStream(map, FileMode.Open, FileAccess.Read, FileShare.Read,
            4096, FileOptions.SequentialScan);
        const int window = 1024;
        var buffer = new byte[4*1024*1024];
        int retained = 0;
        while (true)
        {
            var n = stream.ReadAtLeast(buffer.AsSpan(retained), buffer.Length-retained, false);
            var chunk = buffer.AsSpan(0, retained+n);
            int pos = 0;
            while (pos < chunk.Length)
            {
                var i = chunk[pos..].IndexOf(needle);
                if (i < 0) break;
                pos += i+1;
                int start = Math.Max(0,pos-window);
                int end = Math.Min(chunk.Length,pos+window);
                var hit = Decode(buffer, start, pos, end, id,classId);
                if (hit == null) continue;
                try
                {
                    var am = loader.Load(new[] { (hit.block,hit.offset) });
                    try
                    {
                        if (am.assetsFileList.Any(f => f.fileName.Equals("CAB-"+cab,StringComparison.OrdinalIgnoreCase)
                            && f.Objects.Any(m => (int)m.type == classId && m.m_PathID == id))) return hit;
                    }
                    finally { am.Clear(); }
                }
                catch (Exception) { /* An older packed block may no longer be installed. */ }
            }
            if (chunk.Length < buffer.Length) return null;
            retained = 2*window;
            chunk[^retained..].CopyTo(buffer);
        }
    }

    static Hit Decode(byte[] buffer, int start, int pos, int end, long id, int classId)
    {
        for (var i=pos-1; i>=start; i--)
        {
            if (buffer[i] != 0x97) continue;
            try
            {
                var r = new MessagePackReader(buffer.AsMemory(i,end-i));
                if (r.ReadArrayHeader() != 7) continue;
                r.Skip(); // object name
                var container = r.ReadString();
                if (container == null || !container.StartsWith("assets/asbres/") ||
                    (classId == 43 && !(container.EndsWith(".fbx") || container.EndsWith(".asset")))) continue;
                var block = Path.GetFileNameWithoutExtension(r.ReadString()?.Replace('\\','/'));
                if (block == null || !Regex.IsMatch(block, "^[0-9a-f]{32}$") || r.ReadInt64() != id) continue;
                if (r.ReadInt32() != classId) continue;
                r.Skip(); // asset hash
                var offset = r.ReadInt64();
                if (offset >= 0) return new Hit(container,block,offset);
            }
            catch (Exception) { /* Not a record boundary, or split across chunks. */ }
        }
        return null;
    }
}
