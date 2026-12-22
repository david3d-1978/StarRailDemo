# SrData 数据服务接口文档

服务基址：`http://127.0.0.1:5290`（启动：`dataservice/SrData/bin/Release/net10.0/SrData.exe`）
配置：复制 `SrData/appsettings.example.json` 为 `SrData/appsettings.json`，按本机目录填写 `IndexPath`、`BlocksDir`、`BlocksDirFallback`、`DummyDlls` 等路径；`appsettings.json` 含本机路径，不进仓库。
数据格式：二进制 blob 均为 SRD1 容器（magic+u32头长+JSON头+16对齐二进制区），清单为 JSON
缓存：清单/blob 落盘 `data/srd-cache/`——改服务端转换逻辑后需删对应 manifest_*.json 重建

## 生产接口

### GET /srd/character/{id}
角色全量清单（模型/材质/贴图/动画剪辑blob引用+蒙皮）。例：`/srd/character/mar_7th_00`
首次构建数秒（分层合并动画），之后磁盘缓存秒回。

### GET /srd/scene/{id}
场景静态网格清单（前缀枚举模式，parts 数组：name/mesh blob/collider 标志/room 分组）+ spawn。
博物馆和 m305 保留专属入口。通用场景使用布局和可选场景描述文件，默认由客户端根据碰撞和视野选取出生点。

### GET /srd/layout/{id}
**权威布局清单**（设计数据驱动）：
- `instances[]` 包含 `a`、`pos`、`rotY`、`rotX`、可选的 `rotZ`、`scale` 和 `layer`。旋转为角度，缺省为零。
- `assets{stem}`：`{mesh:blob URL, container, mat:回退材质名, mats:逐槽材质名数组(优先)}`
- `materials{name}`：`{map/normal:贴图blob引用, colors, floats}`——真实纹理引用（externals 三级解析）
- 数据源：`data/layout/<scene>/blocks/*.json`（vendored 自 Dimbreath repo）

### GET /srd/blob/{hash}
内容寻址二进制 blob（模型/贴图/剪辑，SHA 哈希）——客户端按清单引用取

### GET /srd/health · /srd/stats
存活检查 · 索引/缓存统计

## 诊断接口

| 端点 | 用途 |
|---|---|
| `/srd/debug/cabmap?prefix=<路径>` | 构建/读取 CAB hash→容器路径反查映射（材质/纹理目录，磁盘缓存）。**服务重启后需先调一次触发内存加载** |
| `/srd/debug/prefab?path=<容器>` | prefab 结构 dump：对象层级/Transform/MeshRenderer[PathID@FileID]/externals |
| `/srd/debug/prefabmats?path=<容器>&matprefix=<前缀\|block:\|cab:>` | 材质引用解析测试：`cab:` 模式走真实 externals 链 |
| `/srd/debug/mergediag/{id}` | 动画分层合并诊断（common 剪辑命中/轨道构成） |
| `/srd/debug/allclips/{id}` | 角色全部剪辑清单（轨道计数） |
| `/srd/debug/trackpaths/{id}` | 剪辑骨骼路径覆盖 |
| `/srd/debug/clipinfo/{id}` | 剪辑 ACL 压缩统计 |
| `/srd/debug/bindings/{id}` · `/commonbindings/{clip}` | 骨骼绑定矩阵诊断 |
| `/srd/debug/skinning/{id}` | 蒙皮权重诊断 |
| `/srd/debug/scenemats` | 场景材质清单诊断 |

## 关键机制备忘

- **CAB 引用链**：跨文件引用 = `archive:/CAB-hash`；PPtr.FileID N→externals[N-1]（0=自身）
- **材质绑定优先级**：prefab externals 真实链 > stem 命名匹配（三级变体回退）
- **材质转换注意**：服务端改序列化/绑定逻辑后须删 `data/srd-cache/manifest_*.json` 重建
- 前端消费：`server.mjs /api/scene?scene=<id>` 聚合 scene+layout 清单并合并材质字典

## 网页服务适配

- 5190 的 `/api/scene?scene=museum` 并行读取两个清单。布局实例保持原值，材质统一在顶层 `materials` 查找，重名时优先采用布局版本。模型和纹理仍通过 `/srd/blob/<hash>` 读取。场景 ID 优先取 URL，其次取本机配置。
- 当前博物馆的设计坐标与已转换的静态结构、碰撞网格在 X 轴上互为镜像。网页端对博物馆实例的 X 和绕 Y 轴角度取反，保留出生点及网格顶点。若以后服务端统一了坐标，需要同步移除此转换。
- 博物馆布局使用通用 v17 缓存与原始 prefab 绑定。单渲染器优先读取 `mats`，多渲染器读取网格 blob 内各子网格的材质名。可在 `bindingEvidence[资产名].renderers` 逐项对照原始节点、网格及材质顺序。见[博物馆资产核查](MUSEUM.md)。
- 服务模式使用 `lighting` 中的环境配置，不加载旧版 `exhibitArt` 投影画作。
- `projections[资产名][渲染节点路径]` 保存投影控制器，字段包括 `images`、`maleReplacements`、`imageSetNum`、`switchSpeed`、`curve`、`switchEvent` 和可选的 `beam`。图像引用按资源文件和 PathID 核对，图片经 `/srd/blob/` 提供。胶片遮罩保留在渲染器材质的 `map` 中。控制器解析失败时查看 `stats.projectionErrors`。

## m305 布局与夜间渲染

- 布局缓存使用 `manifest_layout_m305_v17_<签名>.json`，保留旧文件。材质贴图引用增加了 `name`、`property`、`scale` 和 `offset`。CAB 映射缓存按规范化前缀生成稳定的文件名，服务重启后可复用。
- `/srd/layout/m305` 的 `lift` 单独记录升降台的 `mesh`、`mat`、`container` 和停靠结构名称 `landing`。前端从静态实例中找出两个停靠点，只移动 Lift_03_c。新增的 `bindingEvidence` 字典记录从原 prefab 核实的材质槽，`meshPathId` 以字符串保存以避免丢失 64 位精度。核对方法见 [M305.md](M305.md)。
- 解析时过滤雪层、遮蔽代理和图案遮罩，避免它们覆盖基础贴图。优先使用每个 prefab 子节点上的原始材质顺序。网页端按图集 UV 处理合并模型，石铺地面优先使用逐槽材质。铁网和灯具的 Special 贴图分别提供 Alpha 镂空和 R 通道发光。
- m305 同样将实例 X 坐标和绕 Y、Z 的角度取反，按 YXZ 顺序应用旋转。网页服务附加探索模式的夜间 V2 配置。前端不会使用展厅的反射平面或展柜灯光。
- 本机 v7 的 94 种可见资产均已核实原 prefab 绑定。屏幕的 `map` 是关屏画面，显示画面使用 `secondtex` 和 `thirdtex`。可通过 `node test-srd-scenes.mjs` 查看有本地补充材质或完全不可见的非碰撞资产数。

### m305 v7 的引用证据

- 可见资产的 `source` 为 `prefab` 或 `bounds`。前者按布局路径找到原 prefab，后者通过所有实例的边界校验复用同族模型。两类都优先使用 mesh 二进制里逐节点的 `submeshes[].material`。原有合并模型可用 `childSlots[节点名]` 单独描述屏幕等子材质。
- `bindingEvidence[stem]` 保存请求路径、实际路径、来源、候选边界误差（米）和渲染节点列表。每项 `renderers[]` 提供节点路径、模型容器、Mesh 名、字符串形式的 PathID、是否经完整表找回以及原始槽顺序。`materialSource=family` 表示同系列图集替代。`stats.unresolvedReasons` 按名称记录跳过原因，`stats.skipped` 统计跳过的实例数。
- 当精简索引缺少外部网格时，后端可按 64 位 Mesh PathID 查找与 IndexPath 同目录的 `sr_full.map`，也可用 `SrData:FullMapPath` 指定位置。读取到候选后还要在已配置的 block 目录核对 CAB、类型和对象编号。缺表时跳过该实例，已解析的布局仍然可用。修改资源索引、完整表或资源包后，需要重新生成对应的清单和 CAB 缓存。

- `bindingEvidence[stem].fromBundle` 表示通过同目录资源包中的完整容器键补齐 prefab。`renderers[].fullMap` 表示单个网格通过完整表找回。`stats.bindingErrors` 记录有 FBX 但无法完整解析 prefab 的原因。`cabmap_v2_*` 按序列化文件的实际容器键建表，旧缓存保留。
- 单渲染器资产保留 `mats`。多渲染器资产按各自 mesh 的子网格材质名绘制。`assets[stem].sharedCollider` 指向已核实共用同一网格的碰撞体，前端另行确认变换重合后才复用碰撞树。

## 第一章楼层连接

网页网关在请求 <code>/api/scene?scene=chapter01</code> 或 <code>?scene=belobog</code> 时加载 square。单场景入口同样可用。网关读取本机 <code>data/layout/_meta/chapter01_topology.json</code>，将当前地点、节点和有向边放进 scene 清单的 <code>chapter.current / nodes / edges</code>。缺少此文件时保持原单场景模式。

### 原始门与出生点

在项目根目录运行 <code>node prepare-waypoints.mjs</code>。默认读取 data/tbg-sparse 里已有的 JSON 或其 Git 缓存，不联网。也可以在命令后加本地数据根目录。生成的 data/chapter01/routes.json 只保存在本机。章节索引或源数据变动后重新运行，再刷新网页。没有该文件时，网关兼容之前的估算入口和 Demo 接驳。

- 输入包括 ExcelOutput/MapEntrance.json、Config/LevelOutput/RuntimeFloor、SharedRuntimeGroup 及入口引用的 NPCDialogue 和 Mission/Act 文件。本机稀疏仓库使用提交 2528556。若仅有文件名而尚无内容，需要先补齐所需 JSON。地图和触发器使用同一份布局坐标系。
- RuntimeFloor 的 StartGroupIndex 是 GroupInstanceList 的零基下标。StartAnchorID 指向组内的 AnchorList。场景切换按 group 和 entity 找到 PropList 中的门，读取 EnterMapEntranceID 并在 MapEntrance 取目的楼层和出生组。对话门从 NPCList 跟到对应的 EnterMapByCondition。明确指定的 StartGroupID 和 StartAnchorID 优先于默认值。
- 门使用实体坐标、绕竖轴旋转后的 Trigger.Offset 与半径或盒体。转换至渲染坐标时镜像 X 和朝向，随后以碰撞网格校正。URL 中 from 记录来处，via 是真实 EntranceID，goal 是后续目的地。多扇门通往同一场景时，地图可用最近的门，现场使用实际触发的门。探索记录保存在浏览器。
- 楼层索引确认 10102004 为搏击俱乐部，20121001 为大矿区，20122001 为铆钉镇，20136001 为旧武器试验场。行政区 ↔ 磐岩镇通过列车与 NPC 切换。磐岩镇可直接进矿区，或经铆钉镇去试验场。三条宾馆间接连接按门的实际目的地逐段走。城市战场没有探索入口，只能从地图预览。
- 原有 data/layout/&lt;id&gt;/blocks 优先。其余场景按 scenes.json 的 stage 查找 data/tbg-sparse/Stages/Outputs/Chapter01/Stages/&lt;stage&gt;_StageData/Blocks。通用布局缓存为 v17。
- 运行 <code>node test-chapter.mjs --graph</code> 核对楼层、引用表与连通性。启动两项服务后运行 <code>node test-chapter.mjs</code> 验证网页、按键及切换。另运行 <code>node test-chapter.mjs --paths</code> 测试可走路径、车站和磐岩镇楼梯。运行 <code>node test-chapter.mjs --train</code> 从广场初始位置用键盘走到列车并往返。截图保存在 data/checks 下。

## 通用场景接入

1. 在本地 `data/layout/<id>/` 放置一个 `*_StageData.json`，将独立区域的 `*_BlockData.json` 放在 `blocks/` 子目录。每个独立 Stage 使用一个目录。id 可用字母、数字、下划线和短横线。仅有 blocks 时也可解析实例。当前跳过文件名含 `_BAT_` 的战斗副本和未启用的实例。
2. 服务模式下直接访问 `http://127.0.0.1:5190/?scene=<id>`。布局来自本机，服务按引用读取用户提供的资源包。服务先按 BlockNodeConfigList 应用块平移和绕 Y 轴旋转，客户端再镜像 X 并采用 YXZ 变换。未处理含俯仰、翻滚或缩放的父块。
3. 可选的 [scenes.json](SrData/descriptors/scenes.json) 支持 name、group、module、chapter、spawn 和 yaw。分组内第一个场景为默认入口。module 是独立建筑的预览前缀，缺少 blocks 时才用于拼装预览。常规接入无需列出模型或材质。若指定 spawn，请使用前端坐标和角度制 yaw。修改描述文件后重新构建并重启服务。
4. SceneCatalog 从 StageData 文件名取得环境标识，Node 在配置的 environmentRoot 查找对应的 CloseView V2 文件。若更换章节，需确保该目录中有相应文件。缺少配置时可用默认照明。运行时按灯具位置补光，使用深度近似接触阴影。动态机关、原版反射探针及跨场景门逻辑不在本次自动装配范围内。

### 核查方法

- `GET /srd/layout/<id>` 的 layoutSource 为 blocks 或 module。v17 布局缓存签名包含场景配置、StageData、分块文件名和内容。布局更新后自动生成新清单，旧缓存仍保留。
- `environmentLights` 来自分块的 EnvironmentDataInfoList。当前解析 552 字节的 Unity Light 记录，按父子层级和分块姿态输出 Unity 坐标，前端统一镜像 X。由 V2 的 `InDoor=false` 选择室外管线，按环境文件的昼夜时段匹配光源网格。命中时关闭模型估算的灯池，未命中时保留灯池回退。`EmissionWeight` 控制发光材质混合，场景大小和雪地开关不参与管线选择。
- `bindingEvidence[stem].inactiveEffects` 区分原始关闭的水特效和 `omittedEffects` 中未解析的引用。一个子网格使用多个材质时，SRD 允许后续绘制共用相同索引区间。顶点色存为 `attrs.color` 的 unorm8x4。部分 UVMove 材质只使用遮罩和扰动图，按设计没有基础颜色图。
- `terrainMasks[stem]` 记录由 StageData 的 `TerrainTexPath` 解析出的纹理。仅当同一资产所有实例指定相同路径时共享，源网格有第二组 UV 时在 SRD 的 `attrs.uv1` 中导出。材质的 `terrainMap` 和 `terrainNormal` 分别保存覆盖层颜色与法线，不覆盖 `map`、`normal`。
- 网关从 V2 配置读取 `textures.WispTex`。路径映射到 `GET /srd/sky/<file>`，服务只读取索引中 Skybox 目录下对应的 TGA 或 PNG 资源。单通道 Alpha8 纹理以 SRD 的 `alpha8` 格式传输，客户端从红通道采样。
- 运行 `node test-square.mjs` 核对建筑材质、玻璃可见性、积雪遮罩、UV、天空、阴影、喷泉及昼夜切换。测试截图保存在 `data/checks/square-*.png`。测试页为两个广角机位使用 58° 视场角，正常游玩保持原有镜头设置。
- 先查看 stats.placements、skipped、convertErrors、bindingErrors 和 resolvedPrefabs。按 bindingEvidence 查每个渲染节点的原始槽位和资源来源。共同目录下的投影材质按真实容器路径识别，避免同名投影子网格覆盖主体。独立 AO 贴花与纯投影网格不当作实体绘制。
- stats.missingMaps 仅列出没有基础颜色图的材质。当前客房窗及透明玻璃只有反射立方图引用，客户端采用透明材质和当前场景的环境反射近似。
- `node test-interiors.mjs` 核对四份实际布局、每个节点的贴图请求、V2 照明、出生、键盘移动、复位及区域切换。坐标方向检查包括走廊的 270° 碰撞根变换。`node test-srd-scenes.mjs`、`node test-lift.mjs` 和 `node test-lift.mjs --call` 用于回归原有场景。

### 大场景材质与渲染

- 室外布局共用 `stageLighting`。天空、雾、光源、曝光和阴影读取 V2 参数。有无天空渐变只影响天空合成。场景物件数量只用于选择批处理、可见性和碰撞优化。竞技场的原始渲染对照开关仍可用于比较夜间效果。
- 材质的 `reflectioncube` 指向带 `faces=6` 的 BC6H 纹理，按面保存完整 mip 链。SrData 在同章节与公共 IBL、HLOD 资源包中验证 CAB 和 PathID。查不到引用时将材质名列入 `stats.missingReflections`，前端可用材质回退色和场景雾色近似反射。
- 反射窗格使用 `_AlphaScale` 调整遮罩，再应用 `_AlphaClipThr`。透射玻璃保留 Special 的部分透明度，普通镂空材质保持阈值裁切。远景贴片按 `_ScenesDistanceType` 保留到相机裁面。

- `m201` 和 `undercity` 使用探索区域的 Day 和 Night 两份 V2 配置，排除 BAT。网页清单通过 lighting.profiles 提供可选环境。默认白天，URL 参数 `time=night` 可切换初始环境。
- `assets[stem].shadowOnly` 标记只参与投影的资源。`stats.shadowOnly` 与 resolvedPrefabs、colliderReferences 分开计数。BC4 单通道贴图的格式标识为 `bc4`，前端兼容旧缓存中的 `raw:26`。
- 超过 1200 条记录的通用布局启用大场景绘制。重复且数据量较大的资产可带 `lod.mesh` 和 `lod.container`。后端核对原始 LOD2 的材质顺序与体积，客户端还要核对网格数量及局部边界。无可靠远景时保留原模型。
- 客户端按模型、几何和镜像方向合并实例，每帧筛选可见集。远景网格在距离包围盒超过 28 米时启用，回到 23 米内恢复近景。透明和蒙皮对象单独绘制。碰撞使用独立的布局数据，不随渲染模型切换。
- 初始加载仍读取整张地图的资源，网格实例化和视锥剔除主要降低每帧提交量。诊断可查看 `window.__scene.getObjectByName('srd_batches').userData.stats`，其中 submitted 和 distant 统计合并绘制的网格实例，不是布局记录数。
- `node test-large-scenes.mjs --compare` 在独立页面中仅切换批处理、远景和可见性筛选，其他场景配置相同。测量文件 `data/checks/large-performance.json` 与实测截图只保留在本机。首次构建布局清单和浏览器读取已生成的清单是两种不同的计时。
