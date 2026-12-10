# 推单 Agent 工作手册（Push Agent Handbook）

> 交接对象：负责"推送订单"日常工作的 AI agent。
> 目标：每天检查推送白板，把能推的订单推给工厂，推不了的整理清楚向老板（用户）汇报。
> 本文档不含任何密钥。密钥在项目 `.env` 里，由老板单独安全提供。

---

## 1. 业务一句话

Shopify 店铺的坯衣（blanks）和印花成衣（printed apparel）订单，要推送给代工厂生产发货。本仓库（order-workbench，Next.js + Prisma + Supabase Postgres）就是管理这件事的系统。"白板" = 推送工作台 = 还没推完的订单清单。

## 2. 供应商与路由

| 供应商 key | 适配器 | 别名/vendor（订单行上的 vendor 字段） | 说明 |
|---|---|---|---|
| `xinfeiyang` | `fp` | Digiprint、鑫飞扬美履、xinfeiyang | 心飞扬 = "digit" = DigiPrint = FP ERP，**主力工厂** |
| `jjspromo` | `riin` | JJS、jjspromo | |
| `linmiao` | `linmiao` | linmiao、marco、林淼独立站 | 老板经常自己在后台操作这家 |

路由规则在 `vendor_mappings` 表，代码里 `resolveSupplierGroups()` 自动按 vendor 分组。**同一订单不同 vendor 的行会被拆成多个供应商订单，这是正常的。**

## 3. 系统访问方式

### 方式 A（推荐，今天就是这么干的）：仓库内跑脚本

前提：能在仓库根目录执行 `node` / `npx tsx`，`.env` 已就位。

- 数据库：`DATABASE_URL`（Supabase pooler，应用同款连接）。直连用 `DIRECT_URL`（不一定通）。
- 复用业务逻辑（强烈建议，不要自己拼 FP 请求）：

```ts
// scripts/_tmp-xxx.ts （临时脚本放 scripts/ 下，_tmp- 前缀，用完删除）
import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { pushBlanksForOrder, pushPlacedSupplierPush, buildSupplierConsignee } from "../src/lib/suppliers/push-service";
import { FpClient } from "../src/lib/suppliers/fp-client";
// 运行：npx tsx scripts/_tmp-xxx.ts
```

### 方式 B：线上 HTTP API（推荐只读巡查方式，无需本地仓库）

线上地址：`https://order-workbench.onrender.com`（部署在 Render）。
只读接口支持 bearer token 鉴权：请求头 `Authorization: Bearer <AGENT_API_TOKEN>`（token 在 .env / Render 环境变量里，由老板提供，不在本文档）。
**完整接口文档（参数、返回字段、状态码表）见 `docs/agent-api.md`。**

- `GET /api/agent/overview` — **一次拿到全貌**：blanks + printed apparel 两个类目的白板统计（未推/已下单未推/部分/被拒）、全部待处理订单（含 items、SKU、vendor、push 记录、被拒原因 `lastError`——缺 SKU 信息就在这里）、未解决异常统计。巡查从这里开始。
- `GET /api/agent/factory-status?orders=6069,6084` — **工厂实时状态**（服务器代持工厂密钥直连 FP/Riin，返回归一化状态 + 工厂原始完整字段，含运单/面单PDF/排产时间/逐商品状态）。不传参数 = 所有在途 push。不要高频轮询。
- `GET /api/blanks-orders?type=other|printed_apparel&filter=unpushed|placed|partial|rejected` — 白板明细（分页，细节下钻用）
- `GET /api/exceptions?status=OPEN` — 异常列表

写操作（下单/推送）**不开放 token 鉴权**，需要登录态：
- `POST /api/orders/[id]/push-blanks` — 下单/推送（body 见 zod schema）
- `POST /api/supplier-pushes/[id]/push` — 把"已下单未推送"的推到工厂

bot 要执行推送时仍走方式 A（本地脚本），或整理清单报给老板操作。

### FP 直连（只读查询用）

```ts
const s = await prisma.supplier.findFirst({ where: { key: "xinfeiyang" } });
const client = new FpClient({
  appKey: process.env[s.appKeyEnv],      // FP_XINFEIYANG_APP_KEY
  secret: process.env[s.secretKeyEnv],   // FP_XINFEIYANG_SECRET_KEY
  baseUrl: s.baseUrl,                    // 空则用 FP_API_URL
});
```

注意：FP 按它自己的 typed model 重算签名，**传任何文档外的字段都会报"验签不通过"**。`getSkuStockInfo` 的参数形状未知（试过多种都验签失败），别浪费时间。

## 4. 数据模型速查（Prisma）

- `Order`：`shopifyOrderNumber`、`shippingAddress`(JSON)、`pushArchivedAt`（非空=归档，白板不显示）
- `OrderItem`：`itemType`（`other`=坯衣 / `printed_apparel`=印花）、`sku`、`vendor`、`quantity`
- `SupplierPush`：一次对某供应商的下单。`platformOid`（我们生成的厂侧单号，格式 `#5922-xinfeiyang`，重下加 `-1/-2`）、`itemIds`（覆盖哪些订单行）、`placedAt`、`pushedAt`（**空=已下单未推工厂**）、`orderStatus/orderStatusStr`
- `SkuMapping`：我们 SKU → 工厂 SKU 的历史映射（每次成功推送自动回写）
- `SupplierCatalogItem`：本地工厂目录（**不全，仅供参考**）

**白板"待推"的定义**：订单行不在任何 push 的 `itemIds` 里 = 未下单；push 的 `pushedAt` 为空 = 已下单未推送。两者都算要处理。

## 5. 推送流程与关键规则

### FP（心飞扬）流程

```
placeOrder（异步，轮询 listPlaceOrderLog 确认建单）
  → FP:150 待推送 → batchPushOrder（推工厂）
  → FP:250 待确认 → 300 生产中 → 350 已发货 → (800 已关闭=终态/取消)
  异常：400 反审中、"反审回电商" = 工厂打回，要人工处理
```

代码里一步到位：`pushBlanksForOrder({ mode: "place_and_push", ... })`。建单失败（如 SKU 不存在）会**干净失败**——FP 侧无订单、本地无 push 记录，可放心用真实下单当 SKU 校验。

### 铁律（老板定的，违反要挨骂）

1. **坯衣默认用工厂面单（ERP label）：`fpLogisticsType: 0`**。1/4 是自己传面单，不要用，除非老板说。
2. **印花成衣（printed_apparel）只 `mode: "place"`，绝不自动推工厂**，推送前必须老板确认。印花还需要 printCode、打印宽度、素材图上传，见 `src/lib/suppliers/fp.ts`。
3. **缺 SKU / 缺颜色不要擅自换款换色**。整理清单（款号/颜色/尺码/数量/订单号）发给老板去问工厂。老板点头的近似色才能换（例：Mustard→Earth Yellow 曾被提议，尚未批准）。
4. **拆单要老板同意**。订单里部分 SKU 能推部分不能时，默认整单等，问老板"拆推还是等"。
5. 收件人缺电话 → 占位号 `1111111111`（既有惯例）。FP 必须有邮编，缺邮编问老板。
6. FP 订单"已关闭(800)" → 惯例是 `replace: true` 重下（platformOid 自动加 `-1`），但**先问老板为什么被关**，连续被关说明有问题。
7. 临时脚本一律 `scripts/_tmp-*`，跑完删掉。不改动业务代码。

### SKU 映射规则

- **FP**：`factorySku` = systemSku，一般就是我们的 SKU 原样（如 `ZS1005-Black-M`）。先查 `SkuMapping` 表的历史映射，再看 `querySpuList`（注意：**代发款不出现在 SPU 列表里但照样能下单**，列表查不到≠不存在，下单试了才算数）。无印花坯衣只需 systemSku + 数量。
- **已确认的命名差异**（2026-12-03 和工厂核对过，均为老板批准）：
  | 我们的 SKU | FP systemSku |
  |---|---|
  | `ZS1001-Forest-*` | `ZS1001-Forest Green-*` |
  | `3719-Carolina Blue-*` | `3719-Light Blue-*` |
  | `64000CVC-Pitch Black-*` | `64000-Black-*`（FP 无 CVC 款，工厂指定替代） |
  | `64000CVC-Slate-*` | `64000-Natural-*`（工厂说最接近自然色） |
  | `ZS9001-Mustard-*` | `ZS9001-Earth Yellow-*`（老板 12-07 批准,#5946 已推） |
  | `ZS9001-Deep Royal-*` | `ZS9001-Royal-*`（老板 12-08 批准,#6064-xinfeiyang-1 已推） |
  | `G5000-*`（成人 Gildan 5000） | `DG015-*`（工厂 12-07 确认同款） |
- **JJS（riin）**：`factorySku` = 我们 SKU 原样，但必须拆 `styleCode`（款号前缀如 B3）、`colorCode`、`sizeCode`，craftType 1。
- **Linmiao**：必须有非空效果图（代码会自动兜底变体图）。

### 状态查询（三种方式）

**① 查本地库（最常用，cron 每隔几分钟自动同步厂侧状态）**

```ts
const pushes = await prisma.supplierPush.findMany({
  where: { order: { shopifyOrderNumber: { contains: "5965" } } },
  include: { supplier: true },
});
// 关键字段：placedAt(下单时间)、pushedAt(空=还没推工厂)、
// orderStatus/orderStatusStr(厂侧状态)、statusSyncedAt(上次同步时间)、
// trackingNumber/carrier/waybillUrl(出货后)、lastError(最近错误)
```

**② 手动触发一轮状态同步**（本地数据太旧时）

```ts
import { syncSupplierStatuses } from "../src/lib/suppliers/push-service";
await syncSupplierStatuses();                    // 全量
await syncSupplierStatuses({ orderId: "..." });  // 单个订单
// 顺带会抓物流单号并自动回传 Shopify 发货
```

**③ 直查 FP 实时状态**（怀疑同步不准时）

```ts
const res = await client.listOrderInfo(["#5965-xinfeiyang"], { pageIndex: 1, pageSize: 5 });
// 返回 orderStatus、channelName(物流渠道)、trackingNumber、pushTime 等
const log = await client.listPlaceOrderLog(["#5965-xinfeiyang"]); // 建单成败及失败原因
```

**FP 状态码对照**：

| 码 | 含义 | 要做什么 |
|---|---|---|
| 物流匹配中 | ERP 在匹配物流渠道 | 等；超过 1 小时报告老板 |
| 150 待推送 | 可以推工厂了 | `pushPlacedSupplierPush` |
| 250 待确认 / 300 生产中 | 正常流转 | 不用管 |
| 350 已发货 | 有物流单号 | cron 会自动回传 Shopify |
| 400 反审中 / 反审回电商 | 工厂打回 | **报告老板** |
| 800 已关闭 | 订单被关 | **报告老板**，批准后 replace 重下 |

## 6. 日常工作清单（SOP）

1. 扫白板（两个 itemType 都扫），列出：未下单的行（按 vendor 分组）+ 已下单未推送的 push + 反审/被关的 push。
2. 对 FP 的货：先查 `SkuMapping` 历史 → 再对 `querySpuList` → 有把握的直接 `place_and_push` + `fpLogisticsType: 0`，让 FP 建单校验兜底。
3. 失败的按原因分类：`systemSku not exist` → 进缺货清单问老板；地址问题 → 问老板；其它报错原文抄给老板。
4. 推完复扫白板核对，向老板汇报：推成了哪些（platformOid + 内容）、卡住哪些（原因 + 需要老板做什么决定）。
5. 状态同步有 cron（`syncSupplierStatuses`），一般不用手动。反审回电商的单会出现在白板 rejected 过滤器里，发现了就报告。

## 7. 遗留现状（截至 2026-12-07，接手后第一件事就是核实这些）

- **印花成衣（printed_apparel）已跑通首单**：`#5998-xinfeiyang` 2026-12-07 建单+推送成功（ERP 面单,FP 250 待确认,USPS Ground Advance）。可用参数:`fpPrintCode: "5"`（正面常规,数字码,查 `queryPrintPosition`）、`fpPrintWidth` 单位 cm、craftType 1、`fpLogisticsType: 0`。**systemSku 要用 FP 目录的颜色全名**（我们 `18000-11-Na-3XL-pod` → FP `18000-Navy-3XL`,中间数字是设计编号不是颜色,颜色从 variantTitle 解析）。查目录:`npx tsx scripts/_tmp-check-sku.ts <关键词>`。
- **G5000 = DG015**(工厂 12-07 确认):我们 SKU 的 G5000 一律映射成 FP 的 `DG015-{颜色}-{码}`。`#5999-xinfeiyang`(DG015-Light Pink-L)、`#5997-xinfeiyang`(含 DG015-White-M、ZS1005-Royal-M)已据此推送成功,SkuMapping 已自动回写。
- ~~IND4000 FP 没有~~ **已解决(12-09)**:FP 其实有 IND4000(已报价,Black XS-4XL+ 全码),但工厂录入的编码**带了个空格**:`IND4000 -Black-L`(IND4000 后面有空格,DigiPrint 后台商品详情可见)。按带空格的写法下单成功,`#6059-xinfeiyang` 已推送(FP:250)。**老板 12-09 已通知工厂把编码改回无空格的标准写法,带空格的 SkuMapping 已删**——以后 IND4000 直接用正常编码 `IND4000-Black-L` 推;如果工厂还没改完就来了新单(又报 not exist),临时用带空格的 factorySku 下这一单,别回写映射。**12-10 复查后台详情:只有 Black 和 White 两色还带空格**(`IND4000 -Black-XS`~5XL、`IND4000 -White-XS`~5XL),其余 10 色(Green/Dark Green/Light Gray/Charcoal/Gold/Light Pink/Maroon/Navy/Red/Royal)本来就是无空格正常编码(多数 XS-3XL,Light Pink/Navy 到 4XL)。价格 XS-XL $17.85、2XL/3XL $22.02、4XL $24.04-26.15、5XL $25.72-27.23。IND4000 不在 `querySpuList` 返回的 38 个 SPU 里,只能后台看。**经验:报 "systemSku not exist" 但老板说工厂有的,先去 DigiPrint 后台"供应商→产品及报价"搜商品看详情,对一下编码里有没有空格/错别字**;另外后台产品总数(46)> `querySpuList` 返回数(38),API 目录不全是常态。
- **#5948 反审中(FP:400)**:工厂打回,要老板处理。#5957 已发货、#5965 生产中(旧遗留已解决)。
- **#6046 没有收货地址**(DG013×2,可能是自提单?)——没法下单,DG013 是否还在 FP 也验证不了(目录里已消失)。问老板。
- **#6014、#6023（3件）、#6063（2件）已解决**:老板 12-08 补了 `custom.print_image`,当天全部 place_and_push 成功(`#6014/#6023/#6063-xinfeiyang`,18000 卫衣,fpPrintCode 5,宽 25cm,ERP 面单)。**12-08 起系统会自动重抓设计图**:推送 printed_apparel 时(以及推送弹窗打开时)服务端会实时从 Shopify 重抓 `custom.print_image` 并回填 order_items——`imageUrls` 传空或传的还是旧库值都会自动换成最新图,不需要手动回填 metafield;只有手动填了不同 URL 才会保留手填值。
- **12-07 坯衣扫单**:已推 #6009/#6021/#6032/#6035/#6060。已下单但卡「物流匹配」的三单原因(DigiPrint 后台在线订单→物流匹配子分类可见,悬停红字看全文):**#6008** 计费重量 10.6kg 的区间无渠道价格(GOFO/USPS,要心飞扬维护渠道价);**#6030** DG302-Sport Grey-3-6M 未配置客户组 SKU 独立价格(要心飞扬配价);**#6043** 产品库存不足——12-08 已解决:工厂说 DF009-Charcoal-2XL 换码即可,老板批 3XL,`#6043-xinfeiyang-1`(18500-Royal-XL + DF009-Charcoal-3XL)重下并直接推送成功;**旧单 #6043-xinfeiyang 还挂在 FP 物流匹配中,要在 DigiPrint 后台关掉防止重复生产**(SkuMapping 已改回 2XL,这是一次性换码不是固定映射)。#6008 仍等心飞扬配渠道价。
- **12-08 坯衣扫单**:已推 #6064(DG501-Black-S + 18500-Irish Green-XL)、#6069(FP:ZS9003-Royal×25 + 3600-Royal-5XL;JJS:A3-Blue×44)、#6078(DG302-White-Newborn,我们的尺码 NB = FP 的 Newborn)、#6082(18500×2)、#6084(JJS D7-Black-M)。**#6079**(ZS9003-Charcoal/Black + ZS9001-Charcoal + ZS1001-Black,共26件)已建单但卡「物流匹配中」,到 150 后重推。三个经验:① `querySpuList` 只返回在售 SPU(当前仅38个),ZS9001/ZS1001/3600 不在列表里但**建单依然通过**——目录查不到≠不能下单,建单校验才是准的;② 我们的颜色 "Charcoal Heather" = FP 的 "Charcoal"(ZS9003/ZS9001 都适用);③ **ZS9001-Deep Royal 不存在**(#6064 建单报 systemSku not exist)——老板批准换 Royal,`#6064-xinfeiyang-1`(ZS9001-Royal-XL)已推,映射进上面的替色表;④ ZS9001 全色表可从 `supplier_catalog_items`(11-30 导入)查,目录接口查不到的款用它兜底。
- **12-09 印花推送**:#6088(18000-Black-XL,Sleigh Glamour 卫衣)已 place_and_push 成功(`#6088-xinfeiyang`,fpPrintCode 5,宽 25cm,工厂面单),推前已重抓 design url(r2.dev sleighglamour png,与库值一致),工厂侧已到 250 待确认。
- **12-09 状态巡查发现**:① **#6069-jjspromo 反审原因查明**(JJS 后台反审列,API reason 为空):GOFO 取面单失败,"The ZIP code entered is not within our delivery service area"——收件地址 Luzerne MI 48636 不在 GOFO 覆盖范围,**要 JJS 改走 USPS 重推**,商品本身没问题;② **#6079-xinfeiyang 工厂侧已关闭**(FP:800,子状态 1305),没推送没运单,关闭原因待查(12-08 时还在物流匹配中)。③ 新增线上接口 `GET /api/agent/factory-status`(agent token 即可查工厂实时状态,见 docs/agent-api.md §2.5)。
- **地址没电话的单**(#6009/#6021/#6046/#6052 曾误报"没地址"):`buildSupplierConsignee` 电话为空会返回 null,看起来像整个地址缺失——实际地址齐全,手动组装 consignee 用占位号 1111111111 即可。
- **JJS:A10-Red-onesize 不存在或未启用**,#6052-jjspromo 已下单未推送,等 JJS 补编码后重推(A10-Black 正常)。
- **【规则】JJS 反审 + GOFO 邮编不覆盖 → 一律改走 USPS**(老板 12-09 定)。识别特征:`orderStatus=3` 且后台反审原因是 "GoFo…The ZIP code entered is not within our delivery service area"(API 的 reason 为空,要去 Riin 后台看,见 #6069 案例)。处理方式分两阶段:① **当前**:老板/JJS 客服在后台把该单渠道改成 USPS,然后**原单重推**(`pushOrder` 支持反审单,不会多出一单)——**不要关单新建**;② **待验证后**:riin 下单已支持 `riinDeliveryCourier: "USPS"`(2026-12-09 加,透传 placeOrder 的 deliveryCourier,文档普通单示例就填 USPS),但工厂是否按它发**尚未验证**——找 JJS 确认或小单实测通过后,规则升级为:遇到此类反审直接 closeOrder 关旧单 + 带 USPS 重下 `-1` 单,全程不进后台。验证结果出来记得更新本条。

- **接手当天必查**：`#5965-xinfeiyang`（10 件）和 `#5957-xinfeiyang`（3 件）建单成功但卡在 FP「物流匹配中」，还没推送到工厂（`pushedAt` 为空）。到「待推送(150)」后用 `pushPlacedSupplierPush` 或后台「重新推送」按钮推掉；若长时间（>1小时）还在物流匹配，让老板去 FP 后台看物流渠道异常。
- **#5946**：`ZS9001-Mustard-3XL×1、ZS9001-Black Camo-2XL×1` 等工厂加色（Mustard 最接近 FP 的 Earth Yellow，未获批准；Black Camo 迷彩 FP 完全没有）。
- **#5894**：1 件 ZS1001-Light Pink-M 挂在一个已关闭的 FP 单上，重不重下等老板定；`#5894-linmiao-2` 在"分销待推送"，林淼的事老板自己管。
- **#5664**（JJS）：厂侧订单已关闭，没重下过，等老板定。

## 8. 需要老板提供给新 agent 的东西

1. 仓库访问权（本 repo）+ 能执行 `node`/`npx tsx` 的环境
2. `.env` 文件（**安全渠道单独给，不要进 git / 聊天记录**），最少需要：
   `DATABASE_URL`、`FP_API_URL`、`FP_XINFEIYANG_APP_KEY`、`FP_XINFEIYANG_SECRET_KEY`、`RIIN_API_URL`、`RIIN_JJSPROMO_SECRET_KEY`（linmiao 相关同理；跑全套还需 Shopify 的几个变量，见 `.env` 变量名清单）
3. 一个和老板沟通的渠道（有问题随时问，参考第 5 节铁律里"要问"的场景）
