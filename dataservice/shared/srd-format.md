# SRD 数据格式 v1（数据服务 ↔ 渲染端共用契约）

坐标约定：右手系、Y 上、米制（服务端按 AnimeStudio ModelConverter 规则转换：顶点/平移 X 取负、四元数 (x,-y,-z,w)、索引绕序翻转、bindpose 共轭变换）。渲染端**不做任何符号修正**。

## 容器：SRD1
```
u8[4]  "SRD1"
u32le  headerLen
u8[headerLen] JSON 头
对齐填充至 16 字节
二进制区（各 buffer 在 JSON 中以 {off,len} 引用，off 相对二进制区起点，16 字节对齐）
```
JSON 头公共字段：`{ "type": "...", "version": 1 }`

## type=mesh（整模：骨架+网格+材质槽引用）
```
{
 nodes: [{name, parent(-1=root), pos[3], rot[4], scale[3]}],   // 骨架/变换树，前序排列
 meshes: [{
   name, node,                        // 挂到哪个 node
   skinned: true|false,
   bones: [nodeIndex,...],            // 蒙皮网格：顶点骨骼索引 → 此表 → nodes
   bindposes: {off,len},              // f32 每骨 16 个（列主序 4x4）
   vb: {off,len}, ib: {off,len},      // 交错顶点缓冲 / u32 索引
   stride,                            // 顶点字节步长
   attrs: {position:{off,format:"f32x3"}, normal:{...}, uv0:{format:"f32x2"},
           tangent:{format:"f32x4"}, skinIndex:{format:"u8x4"|"u16x4"}, skinWeight:{format:"f32x4"}},
   submeshes: [{material, firstIndex, indexCount, baseVertex}]
 }]
}
```
材质只给**名字**（Unity 材质名，如 Mar_7th_00_Mat_Body1_D），贴图不内嵌。

## type=texture
```
{ width, height, format: "bc7"|"bc1"|"bc3"|"bc5"|"rgba8"|"rgb24"|"rgbahalf",
  data: {off,len}, mipmaps: 1 }
```
- bc7/bc1/bc3/bc5 为原始压缩块，客户端建 CompressedTexture，mipmaps=1 表示只有 mip0，需客户端生成或关闭 mipmap。
- rgbahalf 用于 LUT 类小贴图，转 FloatType DataTexture。

## type=clip（动画片段）
```
{ name, duration, sampleRate,
  tracks: [{
    path,                 // 骨骼路径，与 mesh.nodes 的同名节点绑定
    kind: "pos"|"rot"|"scale",
    times: {off,len},     // f32
    values: {off,len},    // pos/scale=f32x3, rot=f32x4
    count
  }]
}
```
轨道已插值展开为关键帧序列，客户端直接建 KeyframeTrack。BlendShape 轨道暂不出（P1 后补）。

## type=material（材质参数，JSON 即可，不走二进制）
材质参数直接放在角色清单里，不单独成 blob。

## 角色清单 GET /srd/character/{id}
```json
{
 "id":"mar_7th_00","displayName":"三月七 · 默认外观","height":1.603,
 "format":"srd/1",
 "model":{"url":"/srd/blob/<hash>","type":"mesh"},
 "clips":{"idle":{"url":"/srd/blob/<hash>","type":"clip","name":"Avatar_Mar_7th_00_Ani_StandBy"},"walk":{...},"run":{...},...},
 "meshes":{"Body":["Mar_7th_00_Mat_Body1_D","Mar_7th_00_Mat_Body2_D"],"Face":"Mar_7th_00_Mat_Face","Face_Mask":false,"Hair":"Mar_7th_00_Mat_Hair"},
 "materials":{
   "Mar_7th_00_Mat_Body1_D":{
     "map":{"url":"/srd/blob/<hash>","type":"texture"},
     "mask":{...},"rampWarm":{...},"rampCool":{...},
     "toon":{"kind":"body"},"colors":{...},"floats":{...},"fill":0.38
   }
 },
 "preload":["/srd/blob/...","..."]
}
```
meshes/materials 的角色语义（toon kind、隐藏 Face_Mask）来自服务端 descriptors/{id}.json 覆盖层；colors/floats 来自 Unity 材质实参。

## 服务端点
- GET /srd/health → {ok, version, indexLoaded, cacheDir}
- GET /srd/character/{id} → 上清单
- GET /srd/blob/{hash} → SRD1 二进制（先查磁盘缓存，没有再现做）
- GET /srd/stats → 耗时与缓存统计
blob hash = sha256(块名+内部偏移+资产PathID+编码器版本)，磁盘缓存文件名即 hash，游戏更新后块哈希变化自然失效。
