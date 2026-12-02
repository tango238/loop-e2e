# loop-e2e × e2e ハイブリッド PoC 報告

実施日: 2026-12-01 / 実施環境: Claude Code クラウドコンテナ（Linux, Node 22.23.5）
※ブリーフ指定の Mac mini はこのセッションに接続されていなかったため、クラウドコンテナで実施した（「4. 詰まった点」の 9）。

## 結論（要約）

- **連携方式は成立し、完了条件 5 項目をすべて満たした。** loop-e2e grow が出したシナリオ YAML を、薄い変換器（`converter/convert.mjs`, 約130行）で `.e2e.ts` に変換して実行した。
- 変換ルールは 2 版ある。**初版**は `expectedResults` の ui 項目を `agent.assert` にしていたが、e2e の `agent.assert` は毎回モデルを呼ぶ仕様のため、2 回目実行でも 2 回のモデル呼び出しが残った。**簡素版**は「loop-e2e の実行器が実行するもの（`steps`）だけを変換し、`expectedResults` の ui 項目はコメントに落とす」に変えたもので、変換器の修正はこの 1 件だけ。以下の数値は断りがなければ簡素版のもの。
- **2 回目実行はテスト全体でモデル呼び出し 0 回**（0.66 秒）。
- **UI を 1 か所変えると、対象が変わった act だけが再プランニングされた**（モデル呼び出し 1 回）。無関係な箇所の変更では再プランニングは起きなかった（0 回）。

## 1. 前提確認の結果

### (a) 巡回対象
`examples/sample-stack/`（nginx 静的 HTML 3 枚 + postgres）。認証は実体のないダミー（任意入力で送信できる）。

- docker が使えない環境のため、`sample-server.mjs` で **nginx.conf と同じ振る舞い**を Node で再現した（`/health`、`try_files $uri $uri/ /index.html`、静的ファイルへの POST は 405）。
- nginx の `try_files` 設定の結果、**`/login` と `/dashboard` は index.html にフォールバック**し、ログインフォームは `/login.html` にしかない（実物の nginx でも同じ挙動のはず。docker では未確認）。そのため PoC の loop-e2e 設定は `loginPath: /login.html` にした。

### (b) 巡回・grow が出力するシナリオの形式
- ファイル: `<scenarioDir>/proposed/<id>.scenario.yaml`（`loop-e2e approve` で `<scenarioDir>/` へ昇格）
- 構造: `src/scenario/schema.ts` の `ScenarioSchema`（zod）
  - `id, title, businessFlow`
  - `steps[]`: `{ action: navigate|click|fill|submit|wait|assert|capture, target, input?, var?, expectedOutcome }`（または multi-act 用 `acts[]`）
  - `expectedResults[]`: `{ kind: ui|api|db|email|log, description, assertion(自然文), apiEndpoint? }`
  - `expectedDbState[]`, `precondition.auth`, `twoFactor?`
- 実物: `loop-e2e grow --crawl-only --skip-prepare`（`USE_CLAUDE_CODE=true`）で 2 本生成 → `scenarios/grow-top-page.scenario.yaml`, `scenarios/grow-login-page.scenario.yaml`（`scenarios/` にコピー済み）。所要 31 秒。

**使用したシナリオ候補:** `grow-top-page`（トップを開き、見出しと「Log in」リンクを確認し、リンクで /login へ遷移）。2 本目 `grow-login-page` も変換器の汎用性確認のため変換・実行した。

## 2. 完了条件チェックリスト

| # | 条件 | 結果 | 数値・証拠 |
|---|---|---|---|
| 1 | 変換した `.e2e.ts` が初回実行で通り、assertion が成功 | ✅ | `logs/v2-run1-first.log`: 1 passed、25.3 秒、モデル呼び出し 1 回（act）。決定論の検証 4 件（`toContainText`×2、`toHaveURL`、HTTP 200）が成功。初版も初回で通過していた（`logs/run1-top-page.log`、3 回） |
| 2 | 手直し箇所数 | ✅ 変換器 **N=1** / テスト直接修正 **M=0** | 変換器の修正 1 件: `expectedResults` の ui 項目を `agent.assert` からコメントに変更。理由は条件 3 を満たすため（初回通過には不要だった）。このほか、レビュー後に方針追加 1 件（決定論的な検証がないシナリオは変換しない）。実行を通すための修正ではなく、既存 2 本の変換結果は変わらない。環境側の回避策は別に 4 件（下表） |
| 3 | 2 回目がモデル呼び出しなしのリプレイで再現 | ✅ | `logs/v2-run2-replay.log`: テスト全体 657ms、AI 行なし、Cache `1 replayed`。`logs/v2-run2-replay-report.json`: act の `metrics.modelCalls=0`、`run.usage.maxModelCallsInStep=0`、`cache.mode=self-finalized (1/1)` |
| 4 | UI を 1 か所変えたとき、再プランニングは該当ステップだけ | ✅（act は 1 つ） | リンク名を変えた実行ではモデル呼び出しが 1 回で、それは対象が変わった act（`target-not-found` → 再記録）。無関係な h1 を変えた実行は 0 回でリプレイのまま。詳細は下表 |
| 5 | 段階ごとの所要時間 | ✅ | 下表 |

### UI 変更実験
| 実行 | UI の変更 | act の状態 | モデル呼び出し | 所要 |
|---|---|---|---|---|
| v2-run3 | 無関係な箇所: `<h1>Sample App</h1>` → `Sample App v2` | リプレイ（`self-finalized`） | **0** | 1.7 秒 |
| v2-run4 | act の対象: リンク名 `Log in` → `Log in now` | `target-not-found`（`tap link "Log in"`）→ エージェントが再実行し再記録 | **1** | 25.8 秒 |
| v2-run5 | 同上のまま | リプレイ | 0 | 1.6 秒 |
| v2-run6 | 元に戻す | `target-not-found`（`tap link "Log in now"`）→ 再記録 | 1 | 25.5 秒 |
| v2-run7 | 元のまま | リプレイ | 0 | 1.6 秒 |

- 変更は `examples/sample-stack/html/index.html` に入れ、実験後 `git checkout` で元に戻した（差分なしを確認済み）。
- **制約:** このテストの act は 1 つだけなので、「他の act がリプレイのまま」は観測できていない。sample-stack には記録できる画面遷移が 1 つしかないため（リンクは 1 本で、`/login` も index.html を返す）、この巡回対象では 2 つ以上の act を持つシナリオを作れない。代わりに上の対照実験（無関係な変更では再プランニングなし）で、再プランニングが「対象が変わった act」に限られることを確認した。
  → **追記で解消:** sample-stack を拡張した後、act が 2 つあるシナリオで確認した（「5. 追記」）。
- リンク名を `Sign in` に変えた場合は、act より前の決定論チェック `toContainText("Log in")` で失敗し、act に到達しない（初版での実行 `logs/run3a-ui-signin.log`。テストの決定論部分は簡素版でも同じなので再実行していない）。

### 段階ごとの所要時間（wall clock）
| 段階 | 所要 | 内訳 |
|---|---|---|
| 導入 | 約 4.5 分 | `npm i e2e@0.23.1` 3.9 秒、関連パッケージ 9 秒。残りは対応版の特定と Chromium 取得失敗への対処（doctor OK まで 265 秒） |
| (候補取得: grow) | 31 秒 | 2 ページ巡回 → 提案 2 本 |
| 変換 | 0.1 秒（実行） | 2 ファイルで 102ms。変換器の作成は手作業 |
| 初回実行 | 25.3 秒 | act 22.7 秒（1 回）。初版は 34.9 秒（3 回） |
| 2 回目実行 | **1.6 秒** | テスト 657ms、act 197ms、0 回。初版は 21.7 秒（2 回） |
| UI 変更実験 | 計 約 56 秒（5 実行） | 上表。初版では計 約 2 分 |

### 環境側の回避策（変換器・テストの外）
| # | 内容 | 理由 |
|---|---|---|
| E1 | sample-stack を Node 静的サーバで代替 | docker デーモンなし |
| E2 | loop-e2e 実行時 `PLAYWRIGHT_BROWSERS_PATH` を、プリインストール Chromium へのシンボリックリンク（rev 1228→1243）に向けた | loop-e2e の playwright 版と環境の Chromium の版ずれ。loop-e2e 本体は不変 |
| E3 | e2e 実行時も同様に rev 1254→1243 へシンボリックリンク | `npx @e2e-dev/web install chromium` がネットワークで失敗 |
| E4 | PoC 用 loop-e2e 設定で `loginPath: /login.html`、`models` を `opus`/`sonnet` エイリアスに | sample-stack の nginx フォールバック／`claude -p` に渡すモデル名 |

## 3. 変換ルール対応表（loop-e2e 出力要素 → e2e ステップ種別）

方針: **loop-e2e の実行器が実行するもの（`steps`）だけを e2e の実行対象にする。**

| loop-e2e の要素 | 条件 | e2e への変換 | 種別 |
|---|---|---|---|
| `steps[].navigate` | target=パス | `app.open(path)` | 決定論（開始位置） |
| `steps[].click` / `submit` | — | `agent.act(goal)`、goal = 対象の説明 + `expectedOutcome` | 到達手順（1 act = 1 goal） |
| `steps[].fill` | 直後の click/submit がある | その goal の文に「X に Y を入力し、」として畳み込む（1 フォーム = 1 ゴール） | 到達手順 |
| `steps[].assert`/`wait` | `url=...` | `expect(browser).toHaveURL(/.../)` | 決定論 |
| `steps[].assert`/`wait` | 先頭が `/`（grow がパスを書く形） | `expect(browser).toHaveURL(パス完全一致)` | 決定論 |
| `steps[].assert`/`wait` | `text=...` | `expect(browser.locator('body')).toContainText(...)` | 決定論 |
| `steps[].assert` | CSS セレクタ + `input` | `expect(browser.locator(sel).first()).toContainText(input)` | 決定論 |
| `steps[].assert`/`wait` | CSS セレクタのみ（`input` なし） | `agent.assert(expectedOutcome)` | 意味判定（意味が自然文にしかない） |
| `steps[].wait` | 数値 ms | 削除（e2e の matcher が自動待機） | — |
| `expectedResults[] kind=ui` | — | **コメントのみ（実行しない）**。初版は `agent.assert(description)` | — |
| `expectedResults[] kind=api` | `GET /path … NNN` が読み取れる | `fetch` + `expect(status).toBe(NNN)` | 決定論 |
| `expectedResults[]` db/email/log, `expectedDbState`, `acts`, `capture`, `twoFactor` | — | TODO コメント（PoC 範囲外） | — |
| シナリオ全体 | 決定論的な検証（URL・文言・HTTP ステータス）が 1 つもない | **変換しない**（exit 3、`.e2e.ts` を書かない）。loop-e2e の候補のまま残す | — |

`expectedResults` の ui 項目を実行しない根拠:
- loop-e2e の実行器（`src/pipeline/executeScenarios.ts`, `src/services/browser/scenarioExec.ts`）は `steps` しか実行しない。`expectedResults` は loop-e2e の LLM 段（`prompts/diff.ts`, `verify/conditional.ts`）に渡す自然文で、意味判定はそちらが受け持つ。
- `grow-top-page` の ui 項目 2 件は、どちらも steps の決定論チェック（見出し・リンクの文言、遷移後 URL）と同じ内容だった。
- e2e の `agent.assert` はリプレイされず、毎回モデルを呼ぶ（`docs/cache.mdx`）。
- 初版では判定の質にも問題があった（下の 3）。

## 4. 詰まった点・想定と違った点

1. **`agent.assert` は常にモデルを呼ぶ**（e2e の仕様）。簡素版でも、steps に意味判定が必要な検証（セレクタだけの assert）があるシナリオでは、その分の呼び出しが毎回残る。例: `grow-login-page` は毎回 2 回（意味判定 1 + 記録できない act 1、`logs/v2-login-page.log`）。
2. **決定論的な検証がないシナリオは変換しない**（PR #4 のレビューで決定）。そのまま変換すると、検証なしのテストになり、e2e は act を記録もしない（後続の検証が通って初めて記録する仕様）。変換器は exit 3 で止め、シナリオは loop-e2e の候補のまま残す。今回の grow 出力 2 本はどちらも決定論的な検証を持つので変換される。
3. **初版で `expectedResults` をテスト末尾の `agent.assert` にしたときの問題。** 判定する画面がずれる（「トップページに…」を遷移後の /login で判定していた。フォールバックで同じ内容が出るので通っていただけ）。また、リンク名を `Log in now` に変えた状態でも「「Log in」リンクが表示される」を合格にした（判定が甘い）。
4. **決定論チェックが UI 文言を固定する。** リンク名を `Sign in` に変えると、act の手前の文言チェックが先に失敗し、自動修復まで到達しない。シナリオが文言を仕様として持っているからで、正しい検出とも言える。「文言は決定論チェックで守り、到達手順は自動修復に任せる」という役割分担を決めておく必要がある。
5. **loop-e2e のシナリオの意味の解釈に食い違いがあり、変換器が補っている。** `src/services/browser/scenarioExec.ts:236-241` を読んだ限り:
   - `assert` の `input` は loop-e2e の実行器では無視される（セレクタの存在しか見ない）。変換器では `toContainText(input)` として使った。
   - grow が出す `wait` の target `/login` は、loop-e2e の実行器では CSS セレクタとして扱われ、成立しないはず。変換器では URL パスとして解釈した。
   - `grow-login-page` の step 3 は、セレクタだけを持ち `expectedOutcome` が「存在しない（要素数0）」。loop-e2e の実行器は「存在する」と判定するので、意味が逆になる。変換器は自然文を正として `agent.assert` に回した。
   （いずれもコードを読んだうえでの判断で、`loop-e2e run` での実行確認はしていない）
6. **画面に変化がない act は記録されない。** `grow-login-page` の「同じ /login に留まる」クリックは `not saved` になり、毎回モデルを呼ぶ。
7. **巡回対象そのものの問題。** nginx フォールバックにより `/login` にフォームがなく、POST は 405 になる。それでも loop-e2e はログイン成功と判定している（URL が変わったため）。grow はこの状態を仕様としてシナリオ化している（「/login にフォームが存在しないこと」を検証する、など）。`test/integration/launch-login.e2e.test.ts` は `/login` にフォームがある前提なので、実物の nginx でも失敗する可能性がある（docker がなく未検証）。
8. **対象が見つからないときは 15 秒待つ。** 再プランニングを含む act は約 24 秒かかる（リプレイは 0.2 秒）。
9. **作業場所とブランチ。** Mac mini がこのセッションに接続されていなかったため、クラウドコンテナで実施した。ブランチは、セッションの制約で指定されている `ccr-313062bd-x97syk` を使った（`poc/e2e-hybrid` は作っていない）。main と loop-e2e 本体には触れていない。プッシュはしていない。
10. **バージョンとモデル経路。** `e2e@0.23.1` は指定どおり。対応する組は `@e2e-dev/web@0.16.0`、`@e2e-dev/acp@0.1.3`。`@agentclientprotocol/claude-agent-acp` は固定せず最新の `0.113.0` を使った（公開されたばかりで、再現性のリスクがある）。API キーがないため、e2e は `claudeCode({ model: 'sonnet' })` で既存の Claude Code ログインを使い、loop-e2e も `USE_CLAUDE_CODE=true` で同じ経路を使った。ログの `$` 表示は概算で、新たな課金サービスは使っていない。

## 5. 追記: #5 の修正と sample-stack の拡張後の再検証

レビュー後の次のアクションとして、#5 を修正し、sample-stack を act が複数あるシナリオを作れる形に広げた。

### 変更内容
| 場所 | 変更 |
|---|---|
| `examples/sample-stack/nginx.conf` | `try_files $uri $uri.html $uri/ /index.html` にして `/login` などで `*.html` を返すようにした。`error_page 405 =200 $uri` で、フォームの POST `/dashboard` にも dashboard.html を返す |
| `examples/sample-stack/html/` | ダッシュボードに Items・Settings へのリンクを追加。`items.html`、`items/apple.html`、`items/banana.html`、`settings.html`（チェックボックスあり）を追加。トップページに Dashboard へのリンクを追加（grow の巡回は常に `/` から始まるため） |
| `src/services/browser/login.ts` | ログイン後に着地したページの HTTP ステータスを、ブラウザの Navigation Timing（`responseStatus`）から読み、4xx/5xx ならログイン失敗にする。読めないときは従来どおり URL で判定する |
| `src/services/browser/login.test.ts` | 上記の単体テスト 3 件（405 で失敗、200 で成功、読めないときは従来の判定） |
| `vitest.config.ts` | 除外を `**/node_modules/**` にした。PoC を `npm ci` すると、入れ子の node_modules 内のテストまで拾われていたため |

### 確認結果
- **ログイン判定:** 修正前の sample-stack（POST が 405）に対して、実ブラウザで `login rejected: ... with HTTP 405` になった。修正後の sample-stack では `/login` でログインに成功した。
- **単体テスト:** loop-e2e の全テスト 620 件が通った（`GITHUB_TOKEN` を外して実行）。環境変数 `GITHUB_TOKEN` が設定されていると `src/config/load.test.ts` の 2 件が失敗するが、変更前の main でも同じ。
- **grow:** 巡回で 5 ページが見つかり、シナリオが 5 本提案された。うち 3 本（`grow-dashboard`、`grow-items`、`grow-settings`）が act を 2 つ以上持つ。
- **act が 2 つのテスト（`grow-dashboard`: Items → Settings）:**

| 実行 | UI | Items の act | Settings の act | モデル呼び出し | 所要 |
|---|---|---|---|---|---|
| v3-run1 | 元のまま | 記録 | 記録 | 2 | 19.7 秒 |
| v3-run2 | 元のまま | リプレイ 0.23 秒 | リプレイ 0.23 秒 | **0** | 2.0 秒 |
| v3-run3 | Settings リンク名 → `Preferences` | **リプレイ 0.21 秒** | `target-not-found` → 再プランニング・再記録 | **1** | 24.9 秒 |
| v3-run4 | 同上のまま | リプレイ | リプレイ | 0 | 1.8 秒 |
| v3-run5 | 元に戻す | リプレイ | `target-not-found` → 再プランニング | 1 | 25.1 秒 |
| v3-run6 | 元のまま | リプレイ | リプレイ | 0 | 1.9 秒 |

  → **UI を 1 か所変えると、対象が変わった act だけが再プランニングされ、他の act はリプレイのまま**であることを、act が 2 つのテストで確認した（完了条件 4 の留保の解消）。
- `grow-login-page`（`/login` にフォームが存在しないことを検証するシナリオ）は、修正前の不具合を仕様として書いたものなので、テストとシナリオから外した。修正後に実行すると正しく失敗する。

### 未確認
- 実物の nginx と docker では確認していない（この環境に docker がないため）。`error_page 405 =200 $uri` と `try_files` の挙動は、Node の代替サーバで同じ振る舞いを再現して確かめた。
- Mac mini での再検証は未実施。

## 6. 追記: Mac mini + docker での再現

本来の環境（Mac mini、Docker Desktop、実物の nginx 1.31.10）で、手順を最初からやり直して再現を確認した（詳細: https://github.com/tango238/loop-e2e/pull/4#issuecomment-7353124350 ）。

- **grow:** ログイン成功、巡回 5 ページ、提案 5 本（うち act が 2 つ以上は 3 本）
- **変換:** 生成したテストがコミット済みのものと一致した
- **`grow-dashboard` の実行:** act の状態とモデル呼び出し回数（2 / 0 / 1 / 0 / 1 / 0）が、クラウドでの結果（「5. 追記」の表）と完全に一致した。違うのは所要時間だけ（Mac mini: 2 回目 0.61 秒、再プランニングを含む実行 約 19 秒）
- **UI 変更:** Settings のリンク名を変えると Settings の act だけが再プランニングされ、Items の act はリプレイのままだった
- **注意:**
  - grow が提案する act 2 つ以上のシナリオの本数は、LLM の出力なので実行ごとに揺れる（同じ Mac mini で 4 本と 3 本）
  - UI のファイルを書き換えてから配信に反映されるまで、少し遅れることがある（Docker Desktop のファイル共有）。反映を確かめてから実行する

これで、ブリーフの完了条件はクラウドと本来の環境の両方で満たされた。

## ファイル
- `converter/convert.mjs` — 変換器（loop-e2e を import しない）
- `scenarios/*.scenario.yaml` — grow の実出力（入力）
- `tests/*.e2e.ts` — 変換結果（手修正なし）
- `e2e.config.ts`, `package.json` — e2e プロジェクト（バージョン固定）
- `loop-project/loop-e2e.config.yaml` — grow 用の設定（`.env` は除外）
- `sample-server.mjs` — sample-stack の代替サーバ

**証跡（実行ログ・report.json・リプレイ記録）は PR から外した。** レビューを受けて、PR には変換器・シナリオ・テスト・設定・REPORT.md だけを残している。本文中の `logs/...` は、コミット `01ae78b` の `poc/e2e-hybrid/logs/` にある（`v2-*` が簡素版、接頭辞なしが初版）。取り出すには:
```sh
git checkout 01ae78b -- poc/e2e-hybrid/logs poc/e2e-hybrid/.e2e
```

## 再現手順
```sh
cd poc/e2e-hybrid && npm ci
node sample-server.mjs &                                   # :3000
# (loop-e2e grow) cd loop-project && USE_CLAUDE_CODE=true npx --prefix ../../.. tsx ../../../src/cli/index.ts grow --crawl-only --skip-prepare
node converter/convert.mjs scenarios/grow-top-page.scenario.yaml -o tests/grow-top-page.e2e.ts
E2E_TELEMETRY_DISABLED=1 npx e2e run tests/grow-top-page.e2e.ts   # 1回目: 記録 / 2回目: リプレイ
```
