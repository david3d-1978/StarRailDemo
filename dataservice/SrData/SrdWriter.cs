using System.Text;
using System.Text.Json;

namespace SrData;

// Writes the SRD1 container: magic + u32 header length + JSON header + 16-aligned binary region.
public sealed class SrdWriter
{
    readonly MemoryStream _bin = new();
    readonly Dictionary<string, object> _header;

    public SrdWriter(string type)
    {
        _header = new Dictionary<string, object> { ["type"] = type, ["version"] = 1 };
    }

    public Dictionary<string, object> Header => _header;

    public Dictionary<string, object> AddBuffer(byte[] data)
    {
        while (_bin.Length % 16 != 0) _bin.WriteByte(0);
        long off = _bin.Length;
        _bin.Write(data);
        return new Dictionary<string, object> { ["off"] = off, ["len"] = data.Length };
    }

    public Dictionary<string, object> AddBuffer(Span<byte> data) => AddBuffer(data.ToArray());

    public byte[] Finish()
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(_header);
        using var ms = new MemoryStream();
        ms.Write("SRD1"u8);
        ms.Write(BitConverter.GetBytes(json.Length));
        ms.Write(json);
        while ((ms.Length + _bin.Length) % 16 != 0 && ms.Length % 16 != 0) ms.WriteByte(0);
        while (ms.Length % 16 != 0) ms.WriteByte(0);
        ms.Write(_bin.GetBuffer(), 0, (int)_bin.Length);
        return ms.ToArray();
    }

    public static byte[] WrapJson(object header, string type)
    {
        // SRD1 blob with no binary region
        var w = new SrdWriter(type);
        foreach (var kv in System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, object>>(JsonSerializer.Serialize(header))!)
            w.Header[kv.Key] = kv.Value;
        return w.Finish();
    }
}
