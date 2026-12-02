# 黑马市场宽度每日运行

更新：2026-11-05。仅采集、校验和发布数据，不执行交易。

## Mac mini 正式收盘更新

北京时间每个交易日 18:10，`com.heima.bao-close-shadow` 保存宝硕原始日线与复权事件凭证。18:25，`com.heima.bao-close-publish` 校验收盘日期、86 个行业、复权、逐股价格和五个指数。18:45 与 19:15 为补偿时段。已发布的收盘只核对线上文件。交易日历决定休市跳过。

- `run_bao_close.py` 读取本地私有归档。已收盘的日期逐日校验，沪深覆盖率至少 95%。历史回补可显式使用最近正式快照的固定分母，正式结果保留分母来源。
- `prepare_bao_release.py` 生成正式宽度及刷新状态两份汇总文件。
- `publish_mini_bao_close.py` 使用 Mac mini 的本项目部署密钥和临时检出目录提交数据，并核对两份正式站文件的摘要。校验失败时保留上次正式数据。
- 机器上的发布目录为 `~/.heima-private-state/publisher`，其中 `seed` 保存校验过的连续起始日线，`tools` 保存经过校验的宝硕与独立行情采集程序，`logs` 和 `runs` 保存运行记录。真实行情和凭据均保存在私有目录。

以下保留 2026 年 11 月初的旧入口与迁移记录。

## 当前范围

- 页面：<https://www.heimaq.com/radar#market-breadth>。
- MA20主指标为沪深A股等权站上比例，含ST、不含北交所；覆盖率至少95%。
- 行业采用sckd实际的86个东财行业；beta沪深京涨跌参与度另列。
- 来源目前不提供MA50，继续留空，不把缺失当成通过。
- 盘中不写入当天收盘。2026年休市日期来自交易所官方年度通知，法定调休周末仍不开市。

## 旧收盘入口

源码目录：`/Users/leon/Library/Mobile Documents/iCloud~md~obsidian/Documents/投资/tools/r02-sector-dashboard`

每日收盘运行：

```bash
python3 daily_breadth.py --scheduled --publish
```

手动核验并发布最近允许的完整收盘（盘中只会复核前一完整收盘）：

```bash
python3 daily_breadth.py --publish
```

首次安装宽度代码才使用 `--include-code`；例行任务不要带此参数。

## 执行与重试

- 已启用Codex任务 `automation-2`「黑马市场宽度每日收盘更新」，状态ACTIVE，本地项目“投资”，执行模型 `gpt-6.1-sol`。北京时间16:40主运行、17:40和18:40补偿运行，工作日触发，脚本再按交易所日历排除休市日。
- 创建日期2026-11-05，按创建时北京时间计算，下次计划为2026-11-05 16:40；实际执行仍要求电脑在线及应用可运行。原 `r02-2` 周度任务未修改，不承担网站每日快照发布。
- 已有当日合格快照时不重复采集，仅核验发布，补偿上次推送或线上部署失败。
- 每次采集最多尝试两轮，间隔30秒；每个HTTP请求有超时，进程锁防止本机重叠运行。
- 本机任务要求电脑开机、联网、桌面应用可运行、本地项目可访问；不保证离线电脑能更新。
- 现有GitHub凭据只有repo范围，没有workflow范围；未创建GitHub Actions，也未新增凭据或扩大权限。

## 云端迁移准备（尚未切换）

- 生产仓库：`internetman/blackhorse-quant`。工作流：`.github/workflows/daily-breadth.yml`。
- Ubuntu 24.04 + Python标准库；使用本job的短期 `GITHUB_TOKEN`，仅 `contents: write`。无PAT、无Vercel token、无新付费服务。
- 定时为UTC08:40/09:40/10:40（北京16:40/17:40/18:40），交易日历仍由脚本检查。GitHub调度可能延迟。
- 初始定时门控 `BREADTH_CLOUD_ENABLED` 未设为 `true` 时不写入；本机 `automation-2` 保持ACTIVE。不能同时打开两套定时写入。
- 手动默认 `publish=false,cold=true`，空缓存实际采集；未到16:00或非交易日只会跳过，跳过不能作为验收成功。
- 首先在收盘后、避开本机计划运行的时段做云端空缓存shadow；再运行 `publish=true,cold=true`，核实新收盘日期、95%覆盖、提交SHA、Vercel部署和线上生成时间/计数。
- 只有上述完整链路验证成功后才暂停本机任务，再将生产库变量 `BREADTH_CLOUD_ENABLED=true`。切换前再次确认没有正在运行的本机写入。
- `--publish-checkout` 在原checkout里提交三份数据白名单，沿用checkout的局部鉴权；正常快进推送，生产分支在采集中变化则明确失败、等待新checkout重试。
- 不带缓存恢复。每个新runner使用空来源缓存；当日已成功的补偿槽保持幂等，只复核线上，不重复采集。
- 工作流摘要记录初始缓存文件数、实际耗时、采集状态、生成时间、覆盖率和运行URL；云端并发组串行，单次最长30分钟。
- 源码库与生产库的云端适配应同步；该段为准备状态，不表示已完成云端实跑、发布或切换。

## 数据与发布保护（适用于本机和云端）

1. 计算最近应有完整收盘日，要求报价、行业MA20与该日期一致。
2. 检查有效样本覆盖率、分子分母和比例，拒绝日期倒退及异常股票范围变化。
3. 全部通过后才原子替换 `market-breadth.json`；失败只更新状态，保留最后成功数据。
4. 保留同口径旧日期已核验计数，不让6日滚动重算抹掉更早已保存历史。
5. 普通发布只允许 `market-breadth.json`、`market-breadth-status.json`、`market-trading-calendar.json`；不运行全站清空复制脚本。
6. 生产库已存在更新日期时拒绝旧本地结果；推送只允许正常快进，不强推。
7. 推送后检查线上快照日期、覆盖率和状态；发布未验证成功必须返回失败，不能报告完成。

## 日历与来源故障

- 日历文件：`market-trading-calendar.json`，浏览器和采集脚本使用同一份。
- 遇到未收录年份，采集脚本只尝试从上交所年度休市页解析完整通知；年份或节日无法核实则失败，不猜测。
- 前端日历缺失或年份未知时展示“暂停判断”，不把旧数据冒充有效。
- 网站保留在线备用行业MA20/参与度；该接口不会替代完整收盘快照，也不会补造MA50。

## 文件和环境

- Python 3.10+，全部使用标准库；需要 `git`、`curl` 和已有生产仓库推送权限。
- 当前本机Python入口：`/Users/leon/.pyenv/shims/python3`。
- 成功快照：`market-breadth.json`；运行状态：`market-breadth-status.json`。
- 成功历史归档：`output/breadth-history/YYYY-MM-DD.json`。
- 每次运行结果：`output/daily-breadth-runs/`；来源缓存：`output/public-breadth-cache/`。
- 任务锁：`output/daily-breadth.lock`，由系统锁管理，进程退出自动释放，不靠删除锁文件解锁。

## 自动化执行提示

进入上述源码目录，运行 `python3 daily_breadth.py --scheduled --publish`。只执行这个已审核入口，不修改交易规则、候选池或其他网页，不新建重复任务，不扩大权限，不创建凭据，不进行任何交易。读最终JSON及退出码：非交易日/未收盘跳过；成功时核对线上真实收盘日期、覆盖率、MA50缺失状态；失败时保留旧快照、记录错误并报告需要处理的问题。不得把盘中或旧日期重标为当天收盘。缺少网络、执行权限、仓库权限或日历来源时报告明确阻塞。
