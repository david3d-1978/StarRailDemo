using System.Text;

namespace SrData;

// Binary reader for sr_index.bin — container path -> (block hash, inner bundle offset).
public sealed class SrdIndex
{
    readonly byte[] _buf;
    readonly uint _nCont, _nBlk;
    readonly long _offBlocks, _offStrings, _offRecords;

    public SrdIndex(string path)
    {
        _buf = File.ReadAllBytes(path);
        if (Encoding.ASCII.GetString(_buf, 0, 8) != "SRIDX001") throw new InvalidDataException("bad magic");
        _nCont = BitConverter.ToUInt32(_buf, 12);
        _nBlk = BitConverter.ToUInt32(_buf, 16);
        _offBlocks = BitConverter.ToInt64(_buf, 20);
        _offStrings = BitConverter.ToInt64(_buf, 28);
        _offRecords = BitConverter.ToInt64(_buf, 36);
    }

    string ReadString(uint off)
    {
        long p = _offStrings + off;
        int end = Array.IndexOf<byte>(_buf, 0, (int)p);
        return Encoding.UTF8.GetString(_buf, (int)p, end - (int)p);
    }

    public string BlockName(uint idx) => ReadString(BitConverter.ToUInt32(_buf, (int)(_offBlocks + idx * 4)));

    // record: u32 nameOff, u32 blockIdx, u64 bundleOffset  (16 bytes)
    int CompareContainer(int recIdx, string key)
    {
        long p = _offRecords + recIdx * 16L;
        uint nameOff = BitConverter.ToUInt32(_buf, (int)p);
        long s = _offStrings + nameOff;
        int i = 0;
        while (true)
        {
            byte b = _buf[s + i];
            if (b == 0) return i < key.Length ? -1 : 0;
            if (i >= key.Length) return 1;
            int c = (char)b - key[i];
            if (c != 0) return c;
            i++;
        }
    }

    int LowerBound(string key)
    {
        int lo = 0, hi = (int)_nCont;
        while (lo < hi)
        {
            int mid = (lo + hi) / 2;
            if (CompareContainer(mid, key) < 0) lo = mid + 1; else hi = mid;
        }
        return lo;
    }

    public bool TryGet(string container, out string block, out long offset)
    {
        int i = LowerBound(container);
        block = null; offset = 0;
        if (i >= _nCont || CompareContainer(i, container) != 0) return false;
        long p = _offRecords + i * 16L;
        block = BlockName(BitConverter.ToUInt32(_buf, (int)p + 4));
        offset = BitConverter.ToInt64(_buf, (int)p + 8);
        return true;
    }

    // All records whose container starts with prefix. Returns list of (container, block, offset).
    public List<(string container, string block, long offset)> Prefix(string prefix)
    {
        var result = new List<(string, string, long)>();
        int i = LowerBound(prefix);
        while (i < _nCont)
        {
            long p = _offRecords + i * 16L;
            var name = ReadString(BitConverter.ToUInt32(_buf, (int)p));
            if (!name.StartsWith(prefix, StringComparison.Ordinal)) break;
            result.Add((name, BlockName(BitConverter.ToUInt32(_buf, (int)p + 4)), BitConverter.ToInt64(_buf, (int)p + 8)));
            i++;
        }
        return result;
    }
}
