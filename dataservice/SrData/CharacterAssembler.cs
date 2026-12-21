using System.Text.Json;
using System.Text.Json.Serialization;
using AnimeStudio;

namespace SrData;

public class CharacterAssembler
{
    readonly SrdIndex _index;
    readonly BundleLoader _loader;
    readonly Game _game;

    public CharacterAssembler(SrdIndex index, BundleLoader loader, Game game)
    {
        _index = index; _loader = loader; _game = game;
    }

    // Loads every live bundle under the character container prefix into one AssetsManager.
    public AssetsManager LoadCharacterAssets(string containerPrefix)
    {
        var entries = _index.Prefix(containerPrefix);
        if (entries.Count == 0) throw new FileNotFoundException("no containers under " + containerPrefix);
        // dedupe same inner bundle
        var distinct = entries.Select(e => (e.block, e.offset)).Distinct().ToList();
        return _loader.Load(distinct);
    }

    public record AssembleResult(
        ModelConverter Model,
        AssetsManager Assets,
        Dictionary<string, Texture2D> TexturesByName,
        Dictionary<string, Material> MaterialsByName,
        List<AnimationClip> CommonClips = null);

    public AssembleResult Assemble(string containerPrefix, string[] clipNames, string bodyType = null)
    {
        var am = LoadCharacterAssets(containerPrefix);
        var objects = am.assetsFileList.SelectMany(f => f.Objects).ToList();

        var animator = objects.OfType<Animator>().FirstOrDefault()
            ?? throw new InvalidDataException("no Animator under " + containerPrefix);

        var clips = objects.OfType<AnimationClip>()
            .Where(c => clipNames.Length == 0 || clipNames.Contains(c.m_Name, StringComparer.OrdinalIgnoreCase))
            .ToArray();

        // layered animation: body-type base clips from the shared 00_common container
        // carry the main-skeleton tracks the character clips lack.
        var commonClips = new List<AnimationClip>();
        if (bodyType != null)
        {
            var commonEntries = _index.Prefix("assets/asbres/characters/avatar/00_common/animation/");
            var commonDistinct = commonEntries.Select(e => (e.block, e.offset)).Distinct().ToList();
            var cam = _loader.Load(commonDistinct);
            var commonObjects = cam.assetsFileList.SelectMany(f => f.Objects).ToList();
            var all = objects.Concat(commonObjects).ToList();
            objects = all;
            // map each wanted character clip to its body-type counterpart by suffix:
            // Avatar_Mar_7th_00_Adv_Ani_Run -> Avatar_Girl_Adv_Ani_Run
            foreach (var name in clipNames)
            {
                var suffix = System.Text.RegularExpressions.Regex.Replace(name, "^Avatar_[A-Za-z0-9]+?_(?=Adv_|Ani_)", "");
                var suffix2 = name.StartsWith("Avatar_") ? name.Substring("Avatar_".Length) : name;
                // strip the character id segment: Mar_7th_00_Adv_Ani_Run -> Adv_Ani_Run
                var mi = suffix2.IndexOf("_Adv_") >= 0 ? suffix2.Substring(suffix2.IndexOf("_Adv_") + 1)
                       : suffix2.IndexOf("_Ani_") >= 0 ? suffix2.Substring(suffix2.IndexOf("_Ani_") + 1)
                       : null;
                if (mi == null) continue;
                var target = "Avatar_" + bodyType + "_" + mi;
                var found = commonObjects.OfType<AnimationClip>()
                    .FirstOrDefault(c => c.m_Name.Equals(target, StringComparison.OrdinalIgnoreCase));
                if (found != null) commonClips.Add(found);
            }
        }

        var options = new ModelConverter.Options
        {
            imageFormat = ImageFormat.Png,
            game = _game,
            collectAnimations = false,
            exportMaterials = true,
            materials = new HashSet<Material>(),
            uvs = Enumerable.Range(0, 8).ToDictionary(i => $"UV{i}", i => (true, 0)),
            texs = new Dictionary<string, int>(),
        };
        var model = new ModelConverter(animator, options, clips.Concat(commonClips).ToArray());

        var textures = objects.OfType<Texture2D>()
            .GroupBy(t => t.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var materials = objects.OfType<Material>()
            .GroupBy(m => m.m_Name).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        return new AssembleResult(model, am, textures, materials, commonClips);
    }
}
