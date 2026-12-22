# 博物馆资产核查 · 2026-12-22

旧布局中有 34 类资产、308 个实例已经加载网格，但所有材质槽都不可见。新版布局从原始 prefab 读取了这 34 类的 56 个模板材质槽，涉及 27 种材质。每种材质都有基础颜色贴图。火炮的 prefab 直接命中索引，其余 33 类由同目录的资源包找回。表内名称来自服务端绑定记录，按渲染器槽位顺序列出。

| 旧清单中的资产 | 实例数 | 原始材质槽 |
|---|---:|---|
| `chap01_prop_museum_railing_01a_lod0` | 169 | `M_Chap01_Prop_FloorLamp_01`、`M_Chap01_Prop_Sofa_01b` |
| `chap01_prop_drawer_02` | 44 | `M_Chap01_Prop_Drawer_01` |
| `chap01_prop_museum_railing_01b_lod0` | 32 | `M_Chap01_Prop_FloorLamp_01` |
| `chap01_pl_largeplant_01_lod0` | 22 | `M_Chap01_PL_LargePlants_01` |
| `chap01_prop_bookshelf_04` | 8 | `M_Chap01_Prop_Chest_01c`、`M_Chap01_Prop_Book_02` |
| `chap01_prop_bookshelf_05_lod0` | 4 | `M_Chap01_Prop_BookShelf_01`、`M_Chap01_Prop_Book_01` |
| `chap01_prop_under_poster_49` | 2 | `M_Chap01_Prop_SideSign_02` |
| `chap01_int_museum_01_platform_01_lod0` | 1 | `M_Chap01_INT_MachineHouse01_Inside_02`、`M_Chap01_INT_Office01_Floor_01` |
| `chap01_int_museum_01_platform_02_lod0` | 1 | `M_Chap01_INT_Office01_Floor_01`、`M_Chap01_INT_MachineHouse01_Inside_02` |
| `chap01_prop_artillery_01` | 1 | `M_Chap01_Prop_Artillery_01` |
| `chap01_prop_cabinet_07` | 1 | `M_Chap01_Prop_Cabinet_06`、`M_Chap01_Prop_Book_02`、`M_Chap01_Prop_Can_01`、`M_Chap01_Prop_PhotoFrame_02`、`M_Chap01_Prop_Cabinet_04_Prop` |
| `chap01_prop_decopainting_04c_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04a` |
| `chap01_prop_decopainting_04d_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04a` |
| `chap01_prop_decopainting_04e_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04b` |
| `chap01_prop_decopainting_04f_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04b` |
| `chap01_prop_decopainting_04g_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04b` |
| `chap01_prop_decopainting_04h_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_DecoPainting_04b` |
| `chap01_prop_decopainting_05a_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_Poster_02` |
| `chap01_prop_decopainting_05b_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_Poster_02` |
| `chap01_prop_decopainting_06_lod0` | 1 | `M_Chap01_Prop_DecoPainting_02`、`M_Chap01_Prop_Poster_03` |
| `chap01_prop_desk_02` | 1 | `M_Chap01_Prop_Desk_01` |
| `chap01_prop_droplight_02` | 1 | `M_Chap01_Prop_DropLight_01` |
| `chap01_prop_iceminion_05_lod0` | 1 | `Chap01_Arch_Under_Rock_05`、`M_Chap01_Prop_IceMinion_01` |
| `chap01_prop_iceminion_06_lod0` | 1 | `Chap01_Arch_Under_Rock_05`、`M_Chap01_Prop_IceMinion_01` |
| `chap01_prop_iceminion_07_lod0` | 1 | `Chap01_Arch_Under_Rock_05`、`M_Chap01_Prop_IceMinion_01` |
| `chap01_prop_iceminion_08_lod0` | 1 | `Chap01_Arch_Under_Rock_05`、`M_Chap01_Prop_IceMinion_01` |
| `chap01_prop_poster_09` | 1 | `M_Chap01_Prop_Poster_03` |
| `chap01_prop_poster_31` | 1 | `M_Chap01_Prop_Poster_01` |
| `chap01_prop_poster_37` | 1 | `M_Chap01_Prop_Poster_01` |
| `chap01_prop_under_poster_23` | 1 | `M_Chap01_Prop_Under_Poster_05` |
| `chap01_prop_under_poster_48` | 1 | `M_Chap01_Prop_SideSign_02` |
| `chap01_prop_under_poster_50` | 1 | `M_Chap01_Prop_SideSign_02` |
| `chap01_prop_under_poster_51` | 1 | `M_Chap01_Prop_SideSign_02` |
| `chap01_prop_under_poster_52` | 1 | `M_Chap01_Prop_SideSign_02` |

## 核查口径

- 另有 167 条放置记录曾在布局生成阶段被跳过，包含 161 个非碰撞实例和 6 个墙体碰撞实例，均未计入上表。两批合并后，非碰撞实例中有可见材质的数量从 557 增至 1026。
- 新版共 1058 条放置记录，对应 230 种可渲染预制体和 32 种碰撞体。每个原始渲染器都可在 `/srd/layout/museum` 的 `bindingEvidence` 中核对 prefab 路径、网格 PathID 和材质槽。布局清单使用 v13 签名缓存，保留旧文件供对照。
- `node test-srd-scenes.mjs` 逐实例对照浏览器网格及材质槽、贴图请求和后端证据，并检查展柜碰撞及光照切换。可见性按场景树和材质开关统计，视锥遮挡仍由渲染器决定。
- 补齐动态投影的胶片遮罩后，全馆仅剩 5 个玻璃或折射罩材质没有基础颜色贴图，均在上表之外。

## 后室动态投影

BackRoom 分块的第 147 号记录指向 `Chap01_Eff_Museum_ProjectorBeam`。其 `ProjectedImage` 节点引用原始 Quad，宽 6.4 米、高 3.6 米。控制组件的 ImageRenderer 与该节点的渲染器 PathID 一致。原始材质的 `_MainTex` 位于跨章节的后处理目录，指向 `Eff_Film`。它提供胶片划痕、灰尘和边缘遮罩。

原始 `MonoEffectProjectorImageControl` 按顺序引用 9 张照片，分三组。索引 6、7 各有男主替换图。单独的交互道具使用 `photo04_1`，当前场景没有把它编入这 9 张图。客户端只读取布局清单中的引用和 SRD 贴图。

| 配置 | 解析值与播放方式 |
|---|---|
| `ImageSetNum` | 2，按从零起算选中第三组。调试面板可手动选组，未模拟任务进度 |
| `SwitchSpeed` | 15，按一个完整周期的秒数解释 |
| `swithProgress` | 7 个原始关键帧，按时间、值和进出切线做三次 Hermite 插值 |
| `VolumetricLightBeam` | 锥角 62.6 度，衰减终点 4 米。沿原始光束变换在场景深度范围内积分 |
| `EvSwitchPage` | 保留原始事件名，未接入音频运行时 |

未取得原游戏的播放方法实现和完整着色器。换页混合、胶片合成和体积光积分为渲染近似。使用 `node test-projection.mjs` 验证，截图保存在本机 `data/checks/`。
