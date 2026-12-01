# loop-e2e × e2e ハイブリッド PoC 報告

実施日: 2026-12-01 / 実施環境: Claude Code クラウドコンテナ（Linux, Node 22.23.5）
※ブリーフ指定の Mac mini はこのセッションに接続されていなかったため、クラウドコンテナで実施した（後述「想定と違った点」）。

## 結論（要約）

- **連携方式は成立する。** loop-e2e grow が出したシナリオ YAML を、薄い変換器（`converter/convert.mjs`, 約130行）で `.e2e.ts` に変換し、**変換器修正 0 件・テスト直接修正 0 件で初回通過**した。
- **2回目実行で `agent.act` はモデル呼び出しなしでリプレイ**された（200ms, `self-finalized`）。ただし **`agent.assert` は e2e の仕様で常にライブ実行**のため、テスト全体としては「モデル呼び出しゼロ」にならない（2 calls）。完了条件 3 は「act ステップについては達成／テスト全体では未達（仕様上不可）」。
- **UI を1か所変えると、該当 act ステップだけが再プランニングされた**（`target-not-found` → エージェントが再実行・再記録）。決定論ステップはそのまま、次回からは新 UI でリプレイ。ただし、変換したテストに act が1つしかないため「他の act はリプレイのまま」は観測できていない（後述）。

## 1. 前提確認の結果

### (a) 巡回対象
`examples/sample-stack/`（nginx 静的 HTML 3枚 + postgres）。認証は実体のないダミー（任意入力で送信できる）。

- docker が使えない環境のため、`sample-server.mjs` で **nginx.conf と同じ振る舞い**を Node で再現（`/health`、`try_files $uri $uri/ /index.html`、静的ファイルへの POST は 405）。
- nginx の `try_files` 設定の結果、**`/login` と `/dashboard` は index.html にフォールバック**し、ログインフォームは `/login.html` にしかない（実物の nginx でも同じ挙動のはず。docker では未確認）。そのため PoC の loop-e2e 設定は `loginPath: /login.html` にした。

### (b) 巡回・grow が出力するシナリオの形式
- ファイル: `<scenarioDir>/proposed/<id>.scenario.yaml`（`loop-e2e approve` で `<scenarioDir>/` へ昇格）
- 構造: `src/scenario/schema.ts` の `ScenarioSchema`（zod）
  - `id, title, businessFlow`
  - `steps[]`: `{ action: navigate|click|fill|submit|wait|assert|capture, target, input?, var?, expectedOutcome }`（または multi-act 用 `acts[]`）
  - `expectedResults[]`: `{ kind: ui|api|db|email|log, description, assertion(自然文), apiEndpoint? }`
  - `expectedDbState[]`, `precondition.auth`, `twoFactor?`
- 実物: `loop-e2e grow --crawl-only --skip-prepare`（`USE_CLAUDE_CODE=true`）で 2 本生成 → `scenarios/grow-top-page.scenario.yaml`, `scenarios/grow-login-page.scenario.yaml`（このディレクトリにコピー済み）。所要 31 秒。

**使用したシナリオ候補:** `grow-top-page`（トップを開き、見出しと「Log in」リンクを確認し、リンクで /login へ遷移）。2 本目 `grow-login-page` も変換器の汎用性確認のため変換・実行した。

## 2. 完了条件チェックリスト

| # | 条件 | 結果 | 数値・証拠 |
|---|---|---|---|
| 1 | 変換した `.e2e.ts` が初回実行で通り、assertion が成功 | ✅ 達成 | `logs/run1-top-page.log`: 1 passed, 34.9s, 3 model calls（act 1 + assert 2）。決定論 expect 4件（toContainText×2, toHaveURL, HTTP 200）も成功。2本目 `grow-login-page` も初回通過（5 calls） |
| 2 | 手直し箇所数 | ✅ 変換器修正 **N=0** / テスト直接修正 **M=0** | 変換器は初版のまま。ただし環境側の回避策は別途4件あり（下表） |
| 3 | 2回目がモデル呼び出しなしのリプレイで再現 | ⚠️ **act は達成／テスト全体は未達** | `logs/run2-top-page.log`: act `200ms`（呼び出しなし、`cache.mode=self-finalized, replayedActions 1/1`）、Cache `1 replayed`。ただし `agent.assert` ×2 がライブ実行され **2 model calls**。e2e の仕様（`docs/cache.mdx`:「agent.assert, agent.waitFor, agent.extract always run live」） |
| 4 | UI を1か所変えたとき、再プランニングは該当ステップだけ | ✅ 達成（制約つき） | 変更B（リンク名 `Log in`→`Log in now`）: act のリプレイが `target-not-found`（`tap link "Log in"`）で停止 → その act だけエージェントが再実行・再記録（`write: saved`）。決定論ステップは変化なし。次の実行（変更UIのまま）は再びリプレイ（206ms）。**制約:** テスト内の act が1つだけなので「他の act はリプレイのまま」は観測できていない |
| 5 | 段階ごとの所要時間 | ✅ 下表 | |

### 環境側の回避策（変換器・テストの外）
| # | 内容 | 理由 |
|---|---|---|
| E1 | sample-stack を Node 静的サーバで代替 | docker デーモンなし |
| E2 | loop-e2e 実行時 `PLAYWRIGHT_BROWSERS_PATH` を、プリインストール Chromium へのシンボリックリンク（rev 1228→1243）に向けた | loop-e2e の playwright 版と環境の Chromium の版ずれ。loop-e2e 本体は不変 |
| E3 | e2e 実行時も同様に rev 1254→1243 へシンボリックリンク | `npx @e2e-dev/web install chromium` がネットワークで失敗 |
| E4 | PoC 用 loop-e2e 設定で `loginPath: /login.html`、`models` を `opus`/`sonnet` エイリアスに | sample-stack の nginx フォールバック（上記）／`claude -p` に渡すモデル名 |

### 段階ごとの所要時間（wall clock）
| 段階 | 所要 | 内訳 |
|---|---|---|
| 導入 | 約 4.5 分 | `npm i e2e@0.23.1` 3.9s、companion 9s。残りは対応版の特定と Chromium 取得失敗→回避（doctor OK まで 265s） |
| (候補取得: grow) | 31s | crawl 2ページ → Opus(Claude Code) で提案 2本 |
| 変換 | 0.1s（実行） | 2ファイル変換 102ms。変換器の作成は手作業 |
| 初回実行 | 34.9s | act 14.8s + assert 9.1s + 9.4s、3 calls |
| 2回目実行 | 21.7s | act **0.2s・0 calls**、assert 12.5s + 7.5s（2 calls） |
| UI変更実験 | 計 約 2 分 | A: 6.5s（失敗、後述）／B: 41.3s（act 27.5s: 15s のコントロール待ち＋再実行）／B再実行: 17.8s（リプレイ）／UI復元後: 41.5s（再度 re-plan）／復元後再実行: 12.7s（リプレイ） |

### UI 変更実験の詳細
| 実行 | UI | act の cache | model calls | 結果 |
|---|---|---|---|---|
| run3a | `Log in`→`Sign in` | （到達せず） | 0 | ❌ step3 の決定論チェック `toContainText("Log in")` で失敗。act に到達しない。キャッシュは保持 |
| run3b | `Log in`→`Log in now` | `missed / target-not-found`（`tap link "Log in"`）→ 再記録 `saved` | 3 | ✅ act だけ再プランニング |
| run3c | 同上のまま | `self-finalized`（replayed 1/1） | 2 | ✅ 新UIでリプレイ |
| run4 | 元に戻す | `missed / target-not-found`（`tap link "Log in now"`）→ `saved` | 3 | ✅ act だけ再プランニング |
| run5 | 元のまま | `self-finalized` | 2 | ✅ リプレイ |

UI 変更は `examples/sample-stack/html/index.html` に入れ、実験後 `git checkout` で元に戻した（差分なしを確認済み）。

## 3. 変換ルール対応表（loop-e2e 出力要素 → e2e ステップ種別）

| loop-e2e の要素 | 条件 | e2e への変換 | 種別 |
|---|---|---|---|
| `steps[].navigate` | target=パス | `app.open(path)` | 決定論（arrange） |
| `steps[].click` / `submit` | — | `agent.act(goal)`、goal = 対象の説明 + `expectedOutcome` | 到達手順（1 act = 1 goal） |
| `steps[].fill` | 直後の click/submit がある | その goal の文に「X に Y を入力し、」として畳み込む（1フォーム=1ゴール） | 到達手順 |
| `steps[].assert`/`wait` | `url=...` | `expect(browser).toHaveURL(/.../)` | 決定論 |
| `steps[].assert`/`wait` | 先頭が `/`（grow がパスを書く形） | `expect(browser).toHaveURL(パス完全一致)` | 決定論 |
| `steps[].assert`/`wait` | `text=...` | `expect(browser.locator('body')).toContainText(...)` | 決定論 |
| `steps[].assert` | CSS セレクタ + `input` | `expect(browser.locator(sel).first()).toContainText(input)` | 決定論 |
| `steps[].assert`/`wait` | CSS セレクタのみ（`input` なし） | `agent.assert(expectedOutcome)` | 意味判定（意味が自然文にしかない） |
| `steps[].wait` | 数値 ms | 削除（e2e の matcher が自動待機） | — |
| `expectedResults[] kind=ui` | — | `agent.assert(description)`（テスト末尾） | 意味判定 |
| `expectedResults[] kind=api` | `GET /path … NNN` が読み取れる | `fetch` + `expect(status).toBe(NNN)` | 決定論 |
| `expectedResults[]` db/email/log, `expectedDbState`, `acts`, `capture`, `twoFactor` | — | TODO コメント（PoC 範囲外） | — |

## 4. 詰まった点・想定と違った点

1. **`agent.assert` は常にライブ**（e2e の仕様）。loop-e2e の `expectedResults` は自然文なので意味判定に回すしかなく、毎回モデル呼び出しが発生する。「2回目はモデル呼び出しゼロ」を目標にするなら、(a) 意味判定を初回／定期実行だけにする、(b) 変換時に既存の決定論チェックで足りる expectedResults を落とす、(c) grow 側で機械可読な assertion を出す、のどれかを決める必要がある（いずれも loop-e2e の仕様に関わるので、今回は実施していない）。
2. **決定論チェックが UI 文言を固定する。** 変更A（`Sign in`）では、act の手前の `toContainText("Log in")` が先に失敗し、self-healing まで到達しない。これはシナリオが文言を仕様として持っているからで、正しい検出とも言える。ハイブリッドでは「文言は決定論で守る／到達手順は self-healing に任せる」という責務分担を明文化する必要がある。
3. **loop-e2e のシナリオ意味論が曖昧で、変換器が解釈を補っている。** `src/services/browser/scenarioExec.ts:236-241` を読んだ限り:
   - `assert` の `input` は loop-e2e の実行器では無視される（セレクタの存在しか見ない）。変換器では `toContainText(input)` として使った。
   - grow が出す `wait` の target `/login` は、loop-e2e の実行器では CSS セレクタとして扱われ、成立しないはず。変換器では URL パスとして解釈した。
   - `grow-login-page` の step 3 は、セレクタだけを持ち `expectedOutcome` が「存在しない（要素数0）」。loop-e2e の実行器は「存在する」と判定するので、意味が逆になる。変換器は自然文を正として `agent.assert` に回した。
   （いずれもコードを読んだうえでの判断で、`loop-e2e run` での実行確認はしていない）
4. **expectedResults をテスト末尾に置くと、判定する画面がずれる。** `「トップページに…リンクが表示される」` を遷移後の /login で判定している。sample-stack のフォールバックで同じ内容が出るので通っているだけ。さらに意味判定は `Log in now` に変えた状態でも「「Log in」リンクが表示される」を合格にした（判定が甘い）。
5. **画面に変化がない act は記録されない。** `grow-login-page` の「同じ /login に留まる」クリックは `not saved` になり、毎回ライブ実行になる。
6. **巡回対象そのものの問題。** nginx フォールバックにより `/login` にフォームがなく、POST は 405 になる。それでも loop-e2e はログイン成功と判定している（URL が変わったため）。grow はこの状態を仕様としてシナリオ化している（「/login にフォームが存在しないこと」を検証する、など）。`test/integration/launch-login.e2e.test.ts` は `/login` にフォームがある前提なので、実物の nginx でも失敗する可能性がある（docker がなく未検証）。
7. **target-not-found では 15 秒待つ。** 再プランニングを含む act は約 27 秒かかる（通常 15 秒、リプレイ 0.2 秒）。
8. **バージョン。** `e2e@0.23.1` は指定どおり導入。対応する組は `@e2e-dev/web@0.16.0`、`@e2e-dev/acp@0.1.3`。`@agentclientprotocol/claude-agent-acp` は固定せず最新の `0.113.0` を使った（公開されたばかりで、再現性のリスクがある）。
9. **モデル経路。** API キーがないため、e2e は `@e2e-dev/acp` の `claudeCode({ model: 'sonnet' })` で既存の Claude Code ログインを使った。loop-e2e も `USE_CLAUDE_CODE=true` で同じ経路を使った。レポートの `$` 表示は ACP が報告する概算で、新たな課金サービスは使っていない。
10. **作業場所とブランチ。** Mac mini がこのセッションに接続されていなかったため、クラウドコンテナで実施した。ブランチは、セッションの制約で指定されている `ccr-313062bd-x97syk` を使った（`poc/e2e-hybrid` は作っていない）。main には触れていない。

## ファイル
- `converter/convert.mjs` — 変換器（loop-e2e を import しない）
- `scenarios/*.scenario.yaml` — grow の実出力（入力）
- `tests/*.e2e.ts` — 変換結果（手修正なし）
- `e2e.config.ts`, `package.json` — e2e プロジェクト（バージョン固定）
- `loop-project/loop-e2e.config.yaml` — grow 用の設定（`.env` は除外）
- `sample-server.mjs` — sample-stack の代替サーバ
- `logs/` — 全実行のログと report.json
- `.e2e/cache/` — 最終的なリプレイ記録

## 再現手順
```sh
cd poc/e2e-hybrid && npm ci
node sample-server.mjs &                                   # :3000
# (loop-e2e grow) cd loop-project && USE_CLAUDE_CODE=true npx --prefix ../.. tsx ../../src/cli/index.ts grow --crawl-only --skip-prepare
node converter/convert.mjs scenarios/grow-top-page.scenario.yaml -o tests/grow-top-page.e2e.ts
E2E_TELEMETRY_DISABLED=1 npx e2e run tests/grow-top-page.e2e.ts   # 1回目: 記録 / 2回目: リプレイ
```
