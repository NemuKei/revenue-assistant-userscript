# spec_003_rank_recommendation_signal

## Purpose

この仕様は、Revenue Assistant のトップ画面で基準日から類似日候補を見つけ、Analyze 画面で詳細根拠を確認するための外部挙動、入力、判定単位、状態管理、UI 契約、未確認論点を定義する。旧版の表形式料金調整候補は履歴として残すが、Nextの入口契約にはしない。

最初の目的は、自動価格変更ではなく、RM（Revenue Manager）が調整を検討する日をカレンダーから短時間で見つけ、必要なときだけ部屋タイプ別根拠へ進めることである。

この仕様で扱う recommendation は、「この価格が正しい」と断定するものではない。利用者に対して、次のような判断支援を行う。

- 今日見るべき候補はどの日付と部屋タイプか。
- この部屋タイプは 1 段階上げを検討する候補か、下げを注意して見る候補か、監視に留める候補か。
- 候補になった根拠は、個人 pace、残室、reference curve からの差分、過去の rank 変更反応、直近 rank 変更の有無、競合価格 snapshot、売上または ADR の状態のどれか。
- 判定に使えるデータが足りない場合、何が不足しているため `判定対象外` または低 confidence なのか。

first phase では、推奨レート金額を出さない。Revenue Assistant の実操作単位に合わせ、`ランク方向` または将来取得できる場合の `推奨ランク` を中心に扱う。

## Product Line Applicability

この仕様には Classic の凍結済み契約、Nextの現行契約、過去の未公開設計証拠が併存する。記述が競合する場合は次の順で適用する。

- `Next`: 現行の実装・配布対象。標準カレンダーの後ろに置く`基準日から似た日を探す`を補助入口とし、表形式の料金調整候補は表示しない。詳細根拠はAnalyzeのbooking curve、競合価格履歴、90日価格推移で確認する。
- `Classic`: 凍結した旧公開契約。カレンダー下9列list / row previewはNextへ戻さない。Classicの慣れたTop / Analyze UI、booking curve、競合価格、価格推移、OH / 個人 / 団体の見方は、問題が確認された箇所以外の表示baselineとして扱う。
- `calendar decision workspace`、`今日の判断 rail`、旧料金調整候補listに関する節は設計履歴であり、Nextのactive contractではない。現在の基準日レンズと矛盾する場合は適用しない。
- 類似日候補の重み、閾値、最大表示件数は合成データ上の仮説であり、実データ評価前のproduction scoring契約とはしない。

## Ownership And Update Trigger

所有者:

- Revenue Assistant userscript の top / analyze 画面における料金調整候補表示。
- `docs/spec_001_analyze_expansion.md` の Analyze booking curve、rank marker、競合価格 snapshot、warm cache と接続する feature line。
- `docs/spec_002_curve_core.md` の reference curve、forecast extension、evaluation extension を、料金調整候補の根拠として使う後続 feature line。

更新トリガー:

- 料金調整候補の表示単位、UI 表示位置、user decision、lifecycle が変わるとき。
- 推奨方向、推奨ランク、priority、confidence、reason code、reason fingerprint の入出力契約が変わるとき。
- Revenue Assistant から current rank、rank ladder、rank price table、rank 反映 API を取得できると確認したとき。
- `rank response`、sales / ADR、競合価格 snapshot、reference curve、forecast result のどれかを scoring に追加するとき。
- bulk apply を検討対象から実装対象へ進めるとき。

## Product Intent / Background

RAU の主線は、独立した本格 RMS（Revenue Management System）を先に作ることではなく、Revenue Assistant 画面上でレート調整判断を軽くすることである。Analyze 日付ページでは、booking curve、部屋タイプ別 card、全体 / 個人 / 団体、reference curve、rank marker、競合価格 snapshotが段階的に入っている。トップ画面では表を増やさず、標準カレンダーから基準日と類似日候補を見つけ、Analyze 画面で詳細根拠を確認できるようにする。

推奨レート金額を出すには、少なくとも次の情報が必要になる。

- プラン別料金。
- 人数別料金。
- 食事条件別料金。
- 現在販売中価格。
- rank ladder と各 rank の上下関係。
- rank 別、日付別、部屋タイプ別の価格表。
- 競合価格の現在値と過去 snapshot。
- 施設ごとの価格方針、最低価格、上限、販売停止、在庫制約。

これらが揃わない段階で金額を出すと、利用者は「RAU が提示した金額が正しい」と受け取りやすい。金額推奨は責任が大きく、間違った場合の影響も大きい。一方で、Revenue Assistant の実操作が販売 rank の変更中心であるなら、first phase の recommendation は `維持`、`1段階上げ検討`、`1段階下げ検討`、`監視`、`判定対象外` のような離散判断として扱うほうが自然である。

トップカレンダーの badge だけでは、RM が「何から作業するか」を決めにくい。一方で、カレンダーは日付と曜日を位置で把握でき、既存業務との認知差が小さい。2026-07-17 以降に検討した Next 設計候補では、既存カレンダーを空間的な基準として残し、`今日の判断` rail と選択詳細で優先度の高い `stayDate x roomGroup` を確認する decision workspace を試した。この設計は未公開の evidence であり、Classic のカレンダー下 9 列 list を置き換えた公開契約ではない。Next は、基準日を選択したときだけ似た日を浮かせる基準日レンズを現行の主導線とする。

Analyze は詳細確認の場として扱う。トップ画面では基準日と類似日候補の根拠要約を出し、Analyze では booking curve、全体 / 個人 / 団体、reference curve、rank 履歴、競合価格などの詳細根拠を見る。基準日または類似日から標準の日付遷移を再利用し、対象日を保ったままAnalyzeへ進めるようにする。

全体 rooms の上振れだけを根拠に個人価格 rank を上げると、団体による押し上げを個人需要の上振れとして誤読する可能性がある。したがって `all` だけではなく、`transient` と `group` を分ける。`all` が基準より多くても `group` が主因なら、個人価格 rank の上げ検討は抑制する。`transient` または個人需要の推定が基準より多いかを重視する。

極小キャパの部屋タイプでは、1 室の変動が稼働率や pace deviation に与える影響が大きい。通常 threshold をそのまま適用すると、1 室の変化で頻繁に候補化される。first phase では、capacity、remaining rooms、観測点数、reference curve 欠損を使い、`eligibility`、`confidence`、`判定対象外` を持たせる。

利用者が「見たが今は触らない」と判断した候補を出し続けると、候補リストが作業キューではなくノイズになる。そのため、user snooze と様子見 cooldown を持つ。様子見は false positive ではない。人間が「今はタイミングではない」と判断したログである。一方、対応不要は「この reasonFingerprint では候補として扱わなくてよい」という false positive 候補としてモデル改善に使える。両者を同じ dismiss として扱わない。

将来の一括反映には、active recommendation だけではなく、user decision、cooldown、resolved、dismissed の状態管理が必要になる。first phase で一括反映を入れない理由は、UI 操作の実装量だけではない。rank ladder、current rank、反映 endpoint、反映直前再検証、部分失敗時の記録、user decision の尊重、small capacity や group-driven の除外など、誤反映を避けるための guardrail が揃っていないためである。

### Rationale That Must Survive Thread Migration

この section は、後続セッションが元の会話を読めない前提で、主要判断の理由を復元するために置く。実装 task ではこの section の意図を崩さない。

1. 推奨レート金額ではなく推奨ランク方向を優先する理由。
   Revenue Assistant の実操作は、販売 rank の変更を中心に行う可能性が高い。first wave では、操作単位に合う `上げ検討`、`下げ注意`、`監視`、`判定対象外` を出すほうが、未確認データを使った金額提示より安全である。推奨レート金額を出すには、プラン、人数、食事条件、販売中価格、競合価格、rank ladder、rank 別価格表、施設方針を合わせて確認する必要がある。これらが揃わない状態で金額を出すと、RAU が価格を断定したように見える。現在 rank と rank ladder が取得できると確認できた場合は、`推奨ランク方向` から `1段階上げ検討` や `1段階下げ検討` のような隣接 rank recommendation へ進める。実価格または rank price table が取れるまでは、厳密な価格弾力性ではなく `ランク反応度` として扱う。

2. トップ画面をcalendar-firstにする理由。
   RMは日付と曜日の位置関係を標準カレンダーで把握している。別の候補表を主役にすると、同じ期間を別の並びで読み直す必要がある。Nextは利用者が1日を基準日に選んだときだけ類似日候補を浮かせ、OH、個人、団体、競合を分けて比較する。部屋タイプ別の深い根拠はAnalyzeで確認する。過去に試した`今日の判断 rail`と`stayDate × roomGroup`の作業キューは設計証拠として残すが、activeな入口契約にはしない。

3. 様子見 cooldown が必要な理由。
   利用者が候補を見たうえで「今は触らない」と判断したものが出続けると、recommendation list は作業キューではなくノイズになる。`様子見` は false positive ではなく、人間が「今はタイミングではない」と判断したログである。`対応不要` は false positive 候補であり、同じ根拠を再表示しないための model 改善 input である。したがって `snoozed_by_user` と `dismissed_by_user` は別状態にする。様子見中でも、priority、confidence、個人需要 pickup、残室率、競合価格、主因、reasonFingerprint が大きく変われば再表示できるようにする。reasonFingerprint は、同じ根拠の繰り返し通知と、新しい根拠による再通知を分けるために持つ。

4. sales / ADR 保存を進める理由。
   rooms だけを見ると、値下げ後に pickup が増えたが ADR が落ちて売上や RevPAR 相当が悪化したケースを、良い反応として誤解する可能性がある。rank response の評価では、rooms だけでなく ADR、sales、RevPAR 相当、net pickup を合わせて見る必要がある。sales / ADR は将来の単価予測と売上予測にも使える。正本上は `/api/v4/booking_curve` response に sales / ADR が含まれることを確認済みである。`RAU-RR-02` では、保存前 compact の保持対象を rooms / sales / ADR fields へ拡張し、後続 task が rank response、単価予測、売上予測の入力証跡として使える状態にした。

5. 一括反映を first phase に入れない理由。
   bulk apply には、rank 反映 API、rank ladder、current rank、反映直前の再取得、recommendation 生成後の別 rank change 確認、部分失敗時の記録、利用者の明示選択、対象除外 guardrail が必要である。精度が担保される前に bulk apply を入れると、誤った rank 変更をまとめて実行する危険がある。ただし、将来の user-confirmed bulk apply を見据え、first phase から recommendation lifecycle と user decision は保存できる設計にする。将来実装する場合も、自動反映ではなく user-confirmed bulk apply を前提にする。

6. 団体と個人を分離する理由。
   `all` が基準より多くても、`group` が主因なら、個人向け販売 rank を上げる根拠としては弱い。団体起因の全体上振れを個人需要の上振れとして扱うと、個人価格 rank を上げる判断を誤る。scoring では `transient` と `group` を分け、個人需要の寄与を確認する。団体起因の候補は、`監視` に留めるか、confidence を下げる。

7. 小キャパを別扱いする理由。
   極小キャパの roomGroup では、1 室の増減だけで稼働率や pace deviation が大きく動く。通常 threshold をそのまま使うと、実務上の優先候補ではないものが頻繁に出る。small capacity は `判定対象外`、または低 confidence として扱う。判定不能やデータ不足は、何も出さずに消すのではなく、diagnostics と reason code に残す。これにより、後続で threshold を調整するときに、なぜ候補化しなかったのかを確認できる。

8. Forecast との関係。
   rank recommendation は forecast そのものではなく、RM 作業キューである。forecast が使えるようになると priority と confidence の精度は上がるが、first wave は reference curve deviation と既存 booking curve で始められる。`RAU-FC-01` の結論は、今すぐ forecast model を実装して scoring に接続するのではなく、`RAU-FC-02` で evaluation dataset、metrics、`ForecastResult v1 candidate` を先に設計することである。forecast を使う場合も、評価済みで diagnostics が許容できると判断した後に priority / confidence の補助要素として接続する。rank recommendation は UI、lifecycle、user decision、rank response、future bulk apply 設計まで含むため、forecast bundle とは独立して扱う。

## Scope

### Next First Phase Candidate

Next first phase の候補では次を行う。Classic への公開済み変更を意味しない。

- 既存カレンダー上で 1 日を基準日に選び、そのときだけ類似日を最大6日浮かせる。カレンダー全体の常時 cluster 色分けは行わない。
- 実画面接続の最初の shell は、通常の日付 click / Analyze 遷移を維持し、`基準日を選ぶ` を明示した選択モード中の次の1日だけを基準日として捕捉する。calendar DOM を安全に特定できない場合、Classic marker、重複 root を検出した場合は fail closed する。
- 狭幅時の Next shell は、Revenue Assistant 側の親要素が viewport より広い固定幅でもその幅を引き継がず、shell 自身を viewport 内へ制限する。Next 自身がdocumentの横overflowを増やさず、OH / 個人 / 団体 / 競合の4指標を読めることを受け入れ条件とする。Revenue Assistant本体のcalendarや親要素の幅、responsive挙動は変更しない。
- `D-20260807-003` / `RAU-UX-155` 以降はcalendar-firstを維持するため、user-facing見出しを内部設計名の`類似日レンズ`ではなく`基準日から似た日を探す`とする。`RAU-UX-178`以降は標準カレンダーを先に表示し、この補助入口のrootを標準カレンダー全体の直後へ置く。候補一覧と比較詳細はviewport幅にかかわらず初期折りたたみにし、先にcalendar上の`基準` / `類似` / `比較` markerを見せる。候補一覧を開いたdesktopでは3列で圧縮し、900px以下の既存2列 / 1列layoutを維持する。利用者が候補一覧または比較詳細を開いた場合は、room typeや比較選択、root再mountによる再描画後も開状態を維持する。680px以下ではbutton / selectを44px以上、Next root自身の横overflowを0とする。
- 類似度は OH、個人 pace、団体 pace、競合価格を別 dimension として扱い、score とともにどの dimension が近いかを説明する。OH / 個人 / 団体 / 競合を統合ラベルへ潰さない。
- 欠損 dimension は明示し、個人とほか2 dimension以上が揃わない日を強い類似候補にしない。0 は欠損と同一視せず `0` と表示し、別の値から差し引いて個人または団体を推測しない。
- live adapterは、基準日未選択ではrequestを行わず、選択後だけ`/api/v2/yad/info`と`/api/v1/suggest/output/current_settings`を各1回GETする。同じ選択中のin-flightだけを重複排除し、完了結果やerrorは保持しない。calendarの同一context再描画ではruntimeが再loadしないため追加GET 0とするが、利用者が基準日を明示的に選び直した場合は施設を再検証して2 endpointを再読込する。施設APIの名称が現在のvisible headerに存在しない、calendar本体が差し替わる、またはcalendarが一時消失した場合は、旧施設・旧期間の基準日、比較、根拠とin-flight結果を破棄する。booking curveと競合価格は既存IndexedDBをreadonlyで読み、database作成、upgrade、全件scan、Classic recordの保存・更新・削除を行わない。通常の表示読込は完全一致keyを使い、booking curve差分取得のcoverage判定だけは`docs/spec_001_analyze_expansion.md`の上限付き`facility-asof`逆順cursorを使える。
- facility identityは`yad_no`だけから作り、APIの施設名は現在の表示contextをfail closedで確認するguardにだけ使う。as-ofは画面の`最終データ更新`、OHはcurrent settingsのstay date / room group一致、個人 / 団体はbooking curve raw cacheのfacility / stay date / as-of / room group / endpoint / query完全一致を必須とする。booking curveはcurrent settingsから組み立てた既存primary keyだけを1件ずつ読み、過去as-ofを探索しない。そのため`古い保存値`はproduction到達状態ではなく合成fixtureだけの防御表示である。競合snapshotはfacility / stay dateの既存indexから1日最大1件だけ読み、index順のそのrecordについて保存有無と取得時刻を示すだけで最新性を保証しない。room type対応未確認のため類似scoreへ入れない。境界を確認できない値は`未取得`またはerrorとし、DOMの標準数値や名称fallbackで補わない。
- 類似日を部分選択し、基準日と同じ画面で日別の OH、個人、団体、競合を比較できるようにする。基準日を変えた場合は比較選択を reset する。
- 同曜日は説明 tag として表示できるが、初期 scoring の隠れた加点にはしない。重み、閾値、最大件数は合成 fixture の仮説であり、実データ評価前に固定しない。
- 深い根拠は Analyze、booking curve、競合価格、価格推移 graph で確認できる導線を残す。Classic候補表の単一行rank調整、様子見、対応不要はNextへ持ち込まない。将来これらの操作を戻す場合は、表の復元とは分け、現行のcalendar-first導線とwrite安全条件を満たす別判断とする。
- first UI shell は read-only とし、類似日の選択だけで rank 変更、browser-local decision、一括調整、write API を実行しない。

### Top Calendar Preselection Summary

- `RAU-UX-162`では、基準日を選ぶ前から、標準calendarの現在の可視範囲に限ってhotel scopeの団体室数と前回調整からの経過日数を表示する。標準date linkの文字、子構造、位置、click、focusを変更せず、Nextが独立した子要素を重ねる。
- 団体室数は、現在のfacility / as-of / stay date / hotel scope / endpoint / queryが一致する保存済みbooking curveだけから直接読む。room group値を合算せず、`all - transient`でも推測しない。直接値の0は`団0`、欠損、stale、不一致、未準備は非表示とする。初回表示の不足sourceは既存bootstrap / daily delta queueへ任せる。標準の月送りで可視stay date fingerprintが変わった場合は、最新の可視範囲のhotel currentだけを有限foregroundとして不足分から補い、Top bootstrap 800 / daily 200の残枠を理由に止めない。room group、reference、可視範囲外、半年prefetchはこのforegroundへ含めない。
- 前回調整日は、既存read-only `/api/v3/lincoln/suggest/status`を可視範囲の最初の日から最後の日まで最大1 GETし、stay dateごとに有効な最新timestampだけを現在のJST日付から`n日前`へ変換する。欠損、invalid response、対象日不一致は非表示とし、0件を`0日前`や`調整なし`へ読み替えない。raw response、実行者、rank名、価格、在庫、予約・顧客情報は保存しない。
- 月送りは、既存calendar nodeの`data-testid`だけが更新される場合も可視range変更として検知する。保存済みhotel sourceをnetwork前に描画し、可視hotel currentの保存ごとに団体cueを段階更新する。次の月送りが来た場合は前rangeの未完了queue / request / rank statusをabortし、最新rangeだけを表示対象にする。同じ可視contextは再計画せず、route / facility / as-of / hidden guard、401 / 403 / 429即停止、自動retryなし、Revenue Assistant write 0を維持する。
- facility名とIDの一致、Top route、visible calendar、document visibilityを確認してから表示・取得する。calendar、facility、route、document visibilityが変わった場合はin-flightを中止して表示を除去する。同じ可視contextではrank statusを自動retryせず、401 / 403 / 429では差分取得を含む同じrunを即停止する。
- この表示追加で、許可endpoint、booking curveの開始間隔 / concurrency / request上限、IndexedDB schema / retention、Revenue Assistant write、Classic / Nextの公開境界は変更しない。manual publication、Tampermonkey更新、更新後の実画面QAは別gateとする。

### Next Operational SLO v0.1 (`RAU-PERF-20`)

Nextの性能目標は、全background取得の完了時間ではなく、RMがTopまたはAnalyzeで次の判断へ進める状態までの時間を正とする。v0.1は達成済みの保証ではなく、計測と改善判断に使うperformance budgetである。段階別のprivacy-safe markerとQA collectorは公開Next `0.2.0.25`へ反映し、Top、Analyze、選択room、競合価格の初回live baselineを各1 sample取得した。全cohortは20件未満のprovisionalであり、SLO合否はまだ判定しない。

計測開始点は、Next runtimeが対象routeと標準hostを安全に確認した時点、または利用者が基準日、room card、競合価格tabを明示操作した時点とする。Revenue Assistant本体のnavigation開始から標準host出現までをNextのlatencyへ混ぜないが、host確認後のfacility / as-of確認、cache read、API取得、描画は含める。標準UIを覆わず操作可能なこと、Revenue Assistant write 0、別施設 / 別routeのstale結果を描画しないことは、latencyとは別のhard guardとする。

| 利用経路 / SLI | 完了条件 | v0.1 SLO |
| --- | --- | ---: |
| Top shell | 可視Top host確認から、標準calendarを塞がないNext shellが描画されるまで | p95 1,000ms以内 |
| Top 保存済み団体cue | 可視Top host確認から、exactな保存済みhotel sourceを持つ全可視日に`団n`が描画され、対象日数 / 利用可能日数が確定するまで | p95 2,000ms以内 |
| Top 前回調整cue | 可視Top host確認から、可視rangeのrank status最大1 GETがreadyとなり、有効eventを持つ日へ経過日数が描画されるまで | p95 3,000ms以内 |
| Top 基準日判断 | 基準日の明示選択から、必要なexact current evidenceと類似日が`ready`になるか、完全な入力coverageから候補0件が確定するまで | p95 3,000ms以内 |
| Analyze shell | 対象Analyze surface確認から、loading / cached stateを示すNext shellが描画されるまで | p95 1,000ms以内 |
| Analyze 全体判断 | `販売設定` surface確認から、全体summaryとhotel current curveが判断可能になるまで | warm p95 2,000ms以内、revalidate p95 3,000ms以内 |
| Analyze 選択room current | room curveの明示openから、そのroomのexact current lineが描画されるまで | p95 3,000ms以内 |
| Analyze 選択room根拠 | room curveの明示openから、必要なcurrent、reference、rank markerの状態が`ready`で確定するまで | p95 5,000ms以内 |
| Analyze room summary | `販売設定` surface確認から、1〜12 roomのsummaryがすべて確定するまで | p95 5,000ms以内 |
| 競合価格 | 競合価格surface確認から保存済み主要graph、またはfresh capture後の主要graphが描画されるまで | cache p95 3,000ms以内、fresh p95 5,000ms以内 |
| interactive開始待ち | critical currentがqueueへ入ってから最初のrequestが開始するまで | p95 250ms以内 |

`warm`は必要なexact current sourceが操作開始時にNext storeまたは有効なClassic read-through seedへ存在する状態、`revalidate`は必要なcurrent sourceの一部が未保存またはdueである状態を指し、どちらにもsourceがないcold取得もこのcohortへ含める。revalidateでは、同じfacility / stay date / scopeの有効なlast-known sourceをnetwork完了前に描画してよいが、`stale-revalidating`と利用者へ示し、decision-ready milestoneへ数えない。保存済みsourceがないcold scopeは0やfreshへ読み替えず、取得完了したscopeからprogressiveに描画する。`overallSettled`、`allRoomSummarySettled`、`selectedRoomCurrentSettled`は、対象currentのdueが0で既存のexact current条件も満たした場合だけreadyとする。施設全体の空storeから行うTop bootstrapはbackground準備であり、Analyze SLOの完了条件へ含めない。Top backgroundだけをbootstrap 800 / daily 200で止め、Analyze foregroundと標準月送りで生じる可視hotel current foregroundはこの件数counterを消費せず固定request-count ceilingを持たない。ただし後者は最新の可視stay dateごとにhotel current最大1件の有限集合だけで、room group、reference、画面外日を含めない。優先順はAnalyze overall current、利用者が開いたroomのcurrent、同roomのreference / rank marker、1〜12 room summary、月送り後の可視hotel current、Topの画面外backgroundとする。有限foregroundがpending中は新しいbackground requestを開始せず、priorityを上げただけでは同じcontextで開始済みのrequestをpreemptしない。Top自動backgroundは50ms以上 / concurrency 20以下、AnalyzeまたはTopの明示操作によるfinite foregroundは35ms以上 / concurrency 20以下とする。due / dedupe、auth / rate-limit / error停止、context / hidden abortは全taskで共有する。route / facility / as-of / visible-range context変更、document hidden、runtime停止では既存契約どおりqueued / in-flightをabortできる。

room数は`1〜6`、`7〜12`、`13〜20`、`21以上`に分けて計測する。`13以上`では全room完了を選択roomのbarrierにせず、hotel summaryと利用者が開いたroomのSLOを優先する。全room curveを最初から展開してSLOを満たそうとせず、既定の折りたたみとprogressive hydrationを維持する。`21以上`でも落ちず、取得密度またはbackground対象を縮退したことを示すが、実装上限はbaseline後の別decisionで固定する。

latencyとcoverageは別SLIとし、outcomeは次の意味へ固定する。

| outcome | 意味 | SLOでの扱い |
| --- | --- | --- |
| `ready` | 必要なexact currentとmilestone必須fieldが揃った | 対象のdecision-ready SLOへ数える |
| `empty` | 必要なreadがすべて正常終了しcoverageも完全だが、rank eventまたは類似候補が意味上0件だった | Topのresolution SLOへ数える。booking curve / room summaryのsource欠損には使わない |
| `partial` | 必要なsourceまたはfieldが欠け、判断材料が不足した | explanation latencyへだけ数える |
| `error` | auth / permission / rate-limit以外を含む終端error | explanation latencyとerror件数へだけ数える |
| `aborted` | hidden、context変更、利用者cancel、runtime停止 | latency母集団から除外しabort件数へ残す |

`ready / empty`の`source`は`cache / network / mixed`のいずれかを必須とする。`source=none, outcome=ready`を許すのはnetwork / dataを必要としないshell milestoneだけである。必要根拠が欠けた`partial / error`は、理由がTop 3,000ms / Analyze・競合価格5,000ms以内に表示されたかを`explanation latency`として別集計し、decision-ready SLOの成功へ数えない。auth / permission / rate-limitはexplanation latencyと停止件数へ記録し、readyへ数えない。

coverageは、Top団体を`renderedExactGroupDates / validExactGroupSourceDates`、Top前回調整を`renderedRankEventDates / validRankEventDates`、Analyze roomを`readyRequiredRoomScopes / requiredRoomScopes`として記録し、分母が1以上のeligible sampleでは100%をguardとする。分母0は`no-source`としてlatency SLOから外し、0 / 0を100%やreadyへ変換しない。rank status responseが正常でevent 0件の場合はrange settlement成功とevent coverage分母0を分け、`調整なし`とは表示しない。速いempty / partial表示でcoverageを達成したことにしない。

SLOは`published Next source revision / marker schema x route / 操作 x warm / revalidate x room数band`ごとに、明示開始したQA collection windowの最新20件のeligible live sampleで判定する。値を昇順に並べ、nearest-rankの`ceil(0.95 x N)`番目をp95とする。20件未満、または安全に20件を収集できないcohortは`provisional`なdescriptive baselineとし、最大値、中央値、sample数、除外理由だけを報告して達成済みとは書かない。document hidden、route / facility / as-of変更、利用者cancelはlatency sampleから除外するがabort件数へ残す。scheduler、milestone、marker schema、request profileを変えたrevisionは同じbaselineへ混ぜない。

20件はSLO complianceを主張するための母数であり、計画due task集合とsession capを変えない可逆なpace試験の開始条件ではない。`RAU-PERF-21B`は100ms / 30 controlの後、通常利用由来の50ms / 20でcold Top 768 start、最大同時20、HTTP / runtime error、401 / 403 / 429、Revenue Assistant write 0の連続windowを確認した。`RAU-PERF-23`は公開Next `0.2.0.30`でfinite foregroundだけを35ms / 30へ進め、連続取得中の操作応答悪化を受けて`0.2.0.31`で35ms / 20へ分け直した。最大同時20でもuncached room差分後に最大3,927msのLong Taskを再現したため、request profileは維持し、scope別の差分model / DOM更新へ進める。Top backgroundの50ms / 20は維持する。controlと各candidateのsampleは同じp95母集団へ混ぜず、source revision、request profile、room数band、warm / revalidateを分けて比較する。

Nextの計測はversionedな`data-ra-fetch-performance-summary`をDOM上に1件だけ置き、`performance.now()`起点のelapsed ms、固定enum、件数だけを保持する。Topはroute / shell / cached group / rank settled / base decision、Analyzeはsurface / shell / overall / selected room current / selected room evidence / all summary、競合価格はsurface / cache paint / fresh settled、schedulerはinteractive queued / started、background planned / started / settled、aborted / error / stopを区別する。現行schedulerはinteractive admissionの次slotでbackgroundを再開するため、実際にpauseしない状態を`background pause`として記録しない。件数は`eligibleVisibleDates`、`validExactGroupSourceDates`、`renderedExactGroupDates`、`validRankEventDates`、`renderedRankEventDates`、`requiredRoomScopes`、`readyRequiredRoomScopes`、planned / started / aborted request、error / stopだけを許可する。`source`は`cache / network / mixed / none`、`outcome`は`ready / partial / empty / error / aborted`、`freshness`は`fresh / stale-revalidating / unknown`の固定値に限定する。`rau-next-performance-v2`ではこれに加え、booking curveの`responseRead`、`responseParse`、`responseCompact`、`sourceRead`、`sourceBuild`、`sourceWrite`、`storedNotify`、`acquisitionPublish`、`referenceRead`、`curveBuild`、`curveRender`、`markerPublish`だけを固定phaseとし、operation内のcount / total ms / max msを集計できる。Long Taskはobserver状態`active / unsupported / error`とcount / total ms / max msだけを持ち、raw entryやattributionを保持しない。phase更新はmemory内で行い、各requestでmarker DOMを更新せず、終端milestoneまたはcoalesced flushだけで反映する。施設ID / 名、stay date、roomGroup ID / 名、URL、価格、在庫、request / response、storage key、Cookie、token、credentialはmarker、console、storage、docsへ残さない。markerはcontext変更でresetし、永続保存せず、console出力は既存debug flagが有効な場合だけ許可する。p95集計はuserscript内へ履歴保存せず、明示実行したQA collectorが各single-run markerをprocess memoryへ集め、そのcollection windowのsource revision、schema、cohort、sample数、p95 / median / max、coverage、除外理由だけを出力する。通常利用をまたぐ20件が揃わない間はprovisionalを維持する。

## Classic To Next Target Contract Matrix

Next は Classic の画面配置を複製しない。実務上の責務を、`探索 = カレンダー`、`根拠確認 = Analyze / graph`、`更新 = 単一候補の明示確認`へ分ける。表形式の料金調整候補は探索UIとして廃止対象だが、そこから到達できた根拠、状態、単一候補の安全操作は個別に parity 判定する。

| Classic の契約 | 判断 | Next target contract | current evidence | cutover gate |
| --- | --- | --- | --- | --- |
| カレンダー下の9列候補表の表構造 / 行内配置 | 廃止 | 基準日を選んだときだけ類似日を浮かせ、同じ画面で部分選択する。候補の探索と週・block単位の判断をカレンダーへ集約し、旧表の構造と行内配置の再現を parity 条件にしない。booking curve / 競合価格preview自体は各機能行の移行gateまで保持する | NextのTopは基準日レンズを実装し、旧9列表を表示しない。fixture / liveで基準日選択、類似marker、部分比較、Analyze導線を確認済み | 基準日なしでは強調0、選択後だけ候補表示、通常の日付click維持、対象日と比較選択が一致する |
| Revenue Assistant標準calendarの黒い値 | 保持 | 標準の黒い値要素の文字、子構造、位置を変更しない。date linkもwrap / reparentせず、position、focus、highlightを変更しない。黒い値をOHへ読み替えず、Next由来のOH / 個人 / 団体とは別契約にする | Revenue Assistant標準画面でlive観測済み。Next shellの非干渉をlive QA済み | desktop / 狭幅 / 再描画後に標準geometryと既存値が不変 |
| Classicが追加する青い`団n` badge | 保持、再構築 | カレンダー上でOH相当の既存黒値と団体数を視覚的に切り分ける役割を残し、団体はhotel scopeの直接取得値だけを青い`団n`表記で示す。room group値を合算せず、標準date linkへ独立した子要素として追加するが標準値要素を上書きせず、0、未取得、非表示を混同しない | Nextはcurrent as-ofのhotel scope exact keyをreadonlyで読み、0は`団0`、欠損 / stale / 不一致は非表示にする。標準値非干渉、表示toggle、再描画、狭幅、cleanup、GET / write境界をfixture / live QA済み | cutover候補として確認済み。Next公開、Tampermonkey switchは別gate |
| Analyze | 保持、入口再設計 | 全部屋タイプと詳細根拠を確認する深掘り画面として残す。基準日または類似日から対象日へ遷移し、旧候補表は再現しない | Nextは対象日を維持してAnalyzeへ遷移し、calendar lensをroute-scopedに休止する。標準3 tabを残し、booking curve、競合価格履歴、90日価格推移の補助表示をClassic UI baselineで再接続した | 入口、標準UI非干渉、3補助表示をfixture / liveで確認済み。今後は公開更新ごとの実画面smokeで維持を確認する |
| booking curve | 保持 | 全体、個人、団体、reference、rank marker、tooltip、ACT空表示を機能契約として維持する。Nextでは選択中日から必要時に開き、全日分を常時展開しない | 標準2 chartを残し、current / 直近型 / 季節型を2 panelへ再接続した。room scopeのrank履歴は最大1 GETでmarker / tableへ接続し、欠損位置を推測しない。Classic / Next保存済みsourceから不足tailだけを補う | ready / 0 / ACT / 欠損 / tooltip / marker、差分取得、標準chart非干渉をfixtureで維持し、公開更新後にClassic seedと100ms / concurrency 30をlive確認する |
| 競合価格 | 保持、入口再構築 | 保存済みsnapshot、人数別graph、部屋タイプ対応の注意を再利用し、選択中日から必要時だけ開く。競合価格だけで候補方向や推奨金額を断定しない | 標準本文を残し、Next専用の日次bounded保存とClassic / Next履歴統合、部屋 / 食事filter、1〜4名の4 panel、5列tooltipを再接続した | snapshot / empty / error、4 panel、同日重複取得0、標準表非干渉をfixture / liveで確認済み |
| 価格推移graph | 保持 | 好評な90日graph、人数別series、filter、tooltip、failure時の次操作をAnalyzeで維持する。Nextカレンダーへの常時埋込みは初期cutover条件にしない | 標準graphを残し、Next専用の不足scope取得とbounded保存、部屋 / 食事filter、1〜4名の4 panel、5列tooltipをClassic UI baselineで再接続した | graph / empty / error / filter / tooltip / own-root overflow、同日再取得0をfixture / liveで確認済み |
| OH / 個人 / 団体 | 必須再接続 | 3軸を別の直接取得値として表示し、0、未取得、未接続を区別する。`all - group`などの差し引きで推測しない。競合も第4軸として分離する | Next read-only adapterとmissing / zero / partial / error fixtureを実装済み。staleはproductionで探索しない過去as-ofの防御表示を合成fixtureだけで確認する。同一room groupだけを比較し、競合はroom type未確認としてscoreから除外する。source / as-of / room type一致、実画面の4軸、類似marker、GET予算、再描画時再利用をlive確認済み | cutover前にcalendar上の団体表記とAnalyze詳細機能のparityを個別確認する |
| 前回変更 / rank history / soft cooldown / 再表示理由 | 保持、配置再設計 | 二重変更を避ける安全状態として、選択中の日付 x 部屋タイプの前回変更、resolved履歴、cooldown、再候補化理由を確認できるようにする。旧表の列配置は引き継がない | Classic実装 / contractは存在。Next選択詳細では未実装 | history欠損、cooldown中、重要変化による再表示、日付 / 部屋タイプ不一致を直接testする |
| 単一行rank調整とguard | guard保持、UI再設計 | `変更内容を確認`から`この内容で変更する`へ進む明示2段階にする。timerによる自動送信を行わず、fresh current rank、同時更新停止、反映確認、自動retryなしを維持する | Classic guardは実装済み。Next UI / writeは未実装で別gate | write有効化は別gate。current-rank mismatch、生成後変更、重複送信、反映未確認、全disabled reasonを直接testする |
| 様子見 | 保持、状態再構築 | 一時保留として日付 x 部屋タイプ x 根拠へ紐づけ、期限またはpriority / confidence / pace / OH / 競合 / reasonFingerprintの重要変化で再表示する | Classic decision storeは存在。Next persistence / lifecycle / 直接testは未実装 | cooldown、重要変化、同一根拠抑制、保存失敗時の非反映を直接testする |
| 対応不要 | 保持、意味を明確化 | 様子見と統合せず、`この根拠では対応不要`として扱う。同じreasonFingerprintを抑制し、根拠、方向、confidence段階が変われば再候補化する | Classic decision storeは存在。Next filter / 再表示 / 直接testは未実装 | 保存 / filter / 再表示、様子見との非混同、理由を利用者が確認できる |
| 自動反映 / 一括反映 / 推奨レート金額 | parity対象外 | Next first phaseでは実装しない。将来もuser-confirmedな別仕様 / 別gateとする | 意図的に未実装 | read-only探索と単一候補guardが実データで安定した後に再判断 |

### Current Evidence Limits

- live shellのread-only adapter、cache key、evidence、view model、UIは接続済みで、sanitized fixtureではready / missing / zero / partial / stale / errorを確認した。ログイン済み実画面でも基準日未選択GET 0、選択時の確認済み2 endpoint各1回、facility guard、4軸、類似marker、部分比較、標準表示切替時の追加GET 0、監視対象write 0、cleanupを確認した。
- calendarの青い`団n`はClassicと同じhotel scopeの団体直接値であり、room group値の合算ではない。Nextはcurrent as-ofのfacility / stay date / hotel scope / endpoint / exact queryが一致する既存primary keyだけを基準日選択後にreadonlyで読み、0は表示、欠損 / stale / 不一致は非表示にする。実画面で92日分のbadge、標準値非干渉、desktop / 390pxの重なり0、標準表示切替時の維持、calendar差替え時の破棄を確認した。
- Analyze導線は対象日の確認済みhrefを再利用し、実画面のようにhrefがない場合だけ標準日付clickへ委譲する。calendar lensはproductionの`/`だけで動かし、Analyzeでは選択 / in-flight根拠を破棄してroot、style、badge、marker、追加accessibility属性を除去する。fixtureでは選択済み状態からAnalyzeへ移った後に追加artifact 0、標準3 tab維持、calendar復帰時idle再mountを確認した。
- ログイン済み実画面へNext candidateを一時注入し、通常日付clickで対象日`/analyze/2026-08-01`を維持した。Analyze上はNext root / style / badge / marker 0、candidate起点request 0、Revenue Assistant write API POST 0、candidate / Revenue Assistant由来console warning / error 0、runtime exception 0だった。外部New Relicのerror-report request失敗1件はcandidate起点ではなく、同一originのconsole errorには数えない。reload後はNext runtime属性も0に戻した。
- 標準Analyzeのbooking curveは全部屋タイプ一覧と2 chartを維持し、Next第三段階Aは既存raw cacheのexact primary keyだけからreference比較をnative末尾へ追加する。合成fixtureではready系列、liveでは対象日のexact cache不足によるemptyを確認したため、実画面ready値は未確認である。rank markerと90日価格推移の人数別比較は未接続であり、parity確認の結論は引き続きcutover不可である。
- 390pxではNext artifactは0だがRevenue Assistant標準Analyze自体に810pxの横overflowがある。Next由来の回帰ではないため今回標準DOMを変更しないが、`RAU-UX-150`の追加rootはviewport内に収め、標準overflowを悪化させない。
- 競合snapshotはfacility / stay date単位の保存有無と、その選択日に読めたrecordの取得時刻だけを表示できる。表示期間内の別日にsnapshotがあっても選択日を`保存値あり`にしない。Revenue Assistant room groupとの対応が未確認なので、競合金額、room type別series、類似scoreへの利用は未接続である。
- 実画面screenshotは施設の非公開データを含むため保存していない。route isolationの視覚証跡は合成fixtureだけで確認し、chartのhover、keyboard、screen readerの完全な監査は`RAU-UX-150`へ残す。
- `check:next:analyze-parity`はroute isolationとClassic固有chart contractを固定し、配布版smokeには`competitor-prices` modeを追加した。競合価格row preview、rank guardの全停止理由、様子見 / 対応不要の保存・filter・再表示は引き続き別のNext contractが必要である。

### Non-goals For Next First Phase

first phase では次を行わない。

- 推奨レート金額を出さない。
- Revenue Assistant への自動反映を行わない。
- 選択範囲の一括反映を行わない。
- PMS、DWH、人数 forecast を必須入力にしない。
- Revenue Assistant 外の外部保存先を必須にしない。
- 未確認 API を確認済みとして扱わない。
- `価格弾力性` という名前を厳密な意味で使わない。実価格変化率が取れない段階では、`ランク反応度` または `rank response` と呼ぶ。

## Data Sources

### Confirmed / Existing

`/api/v4/booking_curve`

- rooms 系列の主要取得元である。
- response には sales / ADR も含まれることが過去調査で確認されている。
- 保存単位は、facility、stayDate、asOfDate、scope、roomGroup、endpoint、query、schema version を持つ raw source とする。
- `RAU-RR-02` では、`src/main.ts` の `compactBookingCurveResponse()` の保持対象を rooms / sales / ADR fields へ拡張し、保存 schema version を `booking_curve_raw_source:v2` へ上げた。保存する raw source は Revenue Assistant response 全文ではなく、RAU が扱う fields と key 情報を保持する compact source である。
- 既存 `booking_curve_raw_source:v1` record は同じ IndexedDB に残るが、v2 の cache key では読まれない。v2 record は次回 API 取得時に作られる。IndexedDB object store と index 構造は変えないため、IndexedDB database version は据え置く。

`/api/v3/lincoln/suggest/status`

- `rm_room_group_id`。
- `rm_room_group_name`。
- `accepted_at`。
- `completed_at`。
- `before_price_rank_name`。
- `after_price_rank_name`。
- `reflector_name`。
- rank change history、resolved 判定、過去 rank response 評価に使う。

`/api/v1/booking_curve/rm_room_groups`

- roomGroup 一覧を取得する。

`/api/v1/suggest/output/current_settings`

- 現状では、部屋タイプ別 capacity、remaining、max の取得に使われている。
- 2026-05-28 の Chrome DevTools Protocol read-only 調査で、`suggest_output_current_settings[].rm_room_groups[].latest_current.price_rank_code` と `latest_current.price_rank_name` が取得できることを確認した。これにより、`stayDate x roomGroup` 単位の current rank はこの endpoint を第一候補にできる。
- 同じ response で `remaining_num_room` と `max_num_room` も取得できる。
- 同じ observation では、`without_meal`、`with_only_breakfast`、`with_only_dinner`、`with_breakfast_and_dinner` は null だった。したがって、プラン別、人数別、食事条件別の価格や rank 関係は、この確認だけでは取得済みとして扱わない。

`/api/v1/rank_sequences`

- 2026-05-28 の Chrome DevTools Protocol read-only 調査で取得できることを確認した。
- response は `rank_sequences[]` を持ち、各要素に `price_rank_code`、`price_rank_name`、`default_sequence` が含まれる。
- 2026-05-28 の追加確認では、Revenue Assistant の配信 JavaScript が `defaultSequence` を「名前順に並べ替える」初期順として扱い、設定保存時は並び替え済みの `priceRankCode` 配列を送信していた。そのため、RAU は `default_sequence` を rank 上げ / 下げの方向として使わない。
- 2026-05-28 の `RAU-RR-16` 追加確認では、設定画面 `設定 > 表示 > 料金ランクの並び順` の route が `/settings/price-rank-sequence` であり、この画面が `GET /api/v1/rank_sequences` の配列順をそのままドラッグリストへ表示することを確認した。保存時は `POST /api/v1/rank_sequences` へ並び替え後の `priceRankCode` 配列を送る。したがって RAU は、manual override がない場合、`rank_sequences[]` の配列順を Revenue Assistant 設定画面の保存済み rank 並び順として扱う。
- 大国町では、設定画面 `料金ランクの並び順` が高ランクから低ランクの順に `1` から `20` へ並んでいる。RAU はこの保存済み順序を source `settings_screen` として優先し、`1` を最高ランク、`20` を最低ランクとして扱う。
- rank 名は企業や施設により、数字系、ローマ字または英字系、記号混在系のいずれもあり得る。同じ数字系や文字系でも、`1` や `A` が最高ランクになる運用と、最低ランクになる運用の両方があり得る。名前パターンだけでは上下関係を安全に断定できないため、数字、ローマ字、英字、記号の推定ロジックを積み増して確認済み source と同等に扱わない。
- カレンダーベースの曜日別関係や、競合価格内での自社料金位置は、rank order source として上下関係を確定する入力にはしない。これらは、rank order が `settings_screen` または `manual_override` で確定している前提で、候補の priority、confidence、reasonCodes、diagnostics を補助する入力候補として扱う。
- 今後、rank order の推定ロジックを追加する場合でも、推定結果は既定値または fallback として扱う。利用者が方向または上下関係を任意変更できる入口を維持し、推定値を確認済みの施設設定または利用者指定より優先しない。
- 設定画面の保存済み順序が取得できない場合に限り、rank 名がすべて整数として読めるなら、RAU は rank 名の数値昇順を高ランクから低ランクへの fallback 順序として推定する。この fallback は、設定画面順序や manual override と同じ確定 source ではなく、source `numeric_rank_name` として UI と diagnostics に明示する。
- `raise_watch` の隣接 recommended rank は、高ランクから低ランクへの順序上で current rank の 1 つ高い rank とする。`lower_watch` の隣接 recommended rank は、同じ順序上で current rank の 1 つ低い rank とする。
- rank order source は `numeric_rank_name`、`settings_screen`、`manual_override`、`unresolved` のいずれかとして扱う。source 優先順位は、利用者が browser-local に保存した `manual_override`、Revenue Assistant 設定画面の保存済み順序である `settings_screen`、設定順序が使えない場合の fallback である `numeric_rank_name`、解決不能の `unresolved` とする。
- rank 名が数値として読めない場合、または施設ごとの上下関係を推定できない場合は、recommended rank を出さず、原因を diagnostics に残す。
- 利用者が manual override を保存した場合は、browser-local の保存値を `manual_override` source として使い、recommended rank を保存後の順序で再計算する。manual override は Revenue Assistant の rank 設定を書き換えない。
- 2026-05-28 の Chrome DevTools Protocol read-only 初回確認では、root 画面から `/settings/site-controller` link を確認し、同 path の fetch は 200 を返したが、rank の全貌や rank order payload は確認できなかった。`RAU-RR-16` で `/settings/price-rank-sequence` と `GET /api/v1/rank_sequences` の関係を追加確認したため、settings screen source は確認済み source として扱う。
- current rank が rank ladder に存在しない場合、rank order を推定できない場合、または current rank が推定順序の端で隣接 rank が存在しない場合は、`recommendedRank` を null にする。
- current rank が推定順序の端にあり、`raise_watch` または `lower_watch` の隣接 rank が存在しない場合、workspace の task または選択詳細には `上限ランク: 上げ余地なし` または `下限ランク: 下げ余地なし` を表示する。これは推奨レート金額や 2 段階以上の rank 移動を出すものではなく、隣接 rank がない理由を利用者に見せるための表示である。

`/api/v1/rank_colors`

- 2026-05-28 の Chrome DevTools Protocol read-only 調査で取得できることを確認した。
- response は `rank_colors[]` を持ち、各要素に `price_rank_code`、`price_rank_name`、`color_no` が含まれる。
- rank 名や表示色の補助に使える。rank の上下関係や価格差を、この endpoint だけから判断しない。

`/api/v1/plan_master/plan_rank_price`

- 2026-05-28 の Chrome DevTools Protocol read-only 調査で、`from=YYYYMMDD` 形式の query では 200 応答を確認した。`from=YYYY-MM-DD` 形式は 400 応答だった。
- response は `plan_rank_prices[]` を持ち、観測 field は `price_rank_code`、`price_rank_name`、`from`、`effective_date`、`manual_from`、`manual_effective_date`、`invalid` だった。
- 2026-05-28 の `RAU-RR-36` 追加確認では、`from=20260501`、`from=20260528`、`from=20260529`、`from=20260501&to=20260531` のいずれも 200 応答で、`plan_rank_prices[]` は 20 件だった。観測 field は前回と同じであり、実価格、金額、人数、食事条件、roomGroup、plan 別価格 field は確認できなかった。
- 同じ追加確認で、Revenue Assistant 配信 JavaScript 内の `plan_rank_price` 呼び出しは `from` parameter を送る実装だった。`current_settings` の `latest_current` は current rank と capacity / remaining には使えるが、観測範囲では `without_meal`、`with_only_breakfast`、`with_only_dinner`、`with_breakfast_and_dinner` が null であり、現在販売中価格の全体像には使えなかった。
- 観測範囲では実価格または金額 field は確認できなかった。したがって、rank price table、現在販売中価格、プラン別・人数別・食事条件別価格は引き続き未確認である。

`/api/v1/lincoln/suggest/reflection_allow`

- 2026-05-28 の Chrome DevTools Protocol read-only 調査で、`suggest_calc_datetime` を付けると 200 応答を返し、`is_allowed` が取得できることを確認した。
- これは rank 反映の許可状態を示す候補であり、一括反映や自動反映の安全性を証明するものではない。request shape、対象行の指定方法、競合更新時の挙動、部分失敗、権限差、error response は未確認である。

JavaScript bundle から見つかった write endpoint 候補

- 2026-05-28 の Chrome DevTools Protocol 調査で、bundle 内に `POST /api/v1/lincoln/price_ranks`、`POST /api/v1/neppan/price_ranks`、`POST /api/v1/tema/price_ranks`、`POST /api/v1/lincoln/suggest`、`POST /api/v3/lincoln/suggest/status` などの候補文字列を確認した。
- これらの write endpoint は実行していない。request body、CSRF、権限、provider 差、対象日付範囲、partial failure、同時更新、rollback、Revenue Assistant 標準 UI との競合条件は未確認である。
- first phase ではこれらの write endpoint を呼ばない。`RAU-RR-11` では feasibility と guardrail を調査し、実行は別判断にする。
- 2026-05-29 の `RAU-RR-48` read-only 追加確認では、標準画面の料金ランク一括反映が `POST v1/lincoln/price_ranks`、`POST v1/tema/price_ranks`、`POST v1/neppan/price_ranks` を site controller ごとに呼び分ける実装候補を確認した。Rakutsu はこの断片では `NotLinked` 扱いだった。
- 同確認で、送信候補 payload は標準画面の `targetSalesSettings` から作られる配列であり、各要素は少なくとも `date`、`rmRoomGroupId`、`priceRankCode` を持つ。現在設定に値がある場合だけ `limitedNumber`、`withoutMeal`、`withOnlyBreakfast`、`withOnlyDinner`、`withBreakfastAndDinner` を同梱する。送信前に key は decamelize されるため、wire format では snake_case になる可能性が高い。ただし実 POST を実行していないため、server が必須とする field、null 許容、空配列、日付範囲、複数 roomGroup 混在、provider 差は未確認である。
- 標準 UI には、modal 内の未反映 state、`最初からやり直す`、`閉じる` 時の確認 prompt、`続けて反映する` state、成功、一部失敗、失敗の通知種別がある。ただし、これは送信前の取り消しと送信後の結果表示に関する手掛かりであり、送信後に Revenue Assistant 側が一定時間の rollback または undo を提供することは確認していない。
- したがって、RAU からトップ画面で rank 変更を実装する場合でも、標準 UI と同じ write endpoint をすぐ呼ぶのではなく、少なくとも変更内容の明示確認、現在 rank 再取得、対象 `stayDate x roomGroup` の固定、隣接 rank 限定、送信前取消、送信結果の成功 / 一部失敗 / 失敗記録、同時更新検知、実 POST の低リスク確認を別 task で満たす必要がある。

### Single-row Rank Change From Top List

2026-05-29 の `RAU-RR-51` では、利用者が実務上変更してよい対象として選んだ `2026-07-23 x キャンプ、ツインS` の rank 変更 `11 -> 10` を Revenue Assistant 標準 UI 経由で実行し、Chrome DevTools Protocol で通信を観測した。

この観測により、標準 UI で任意 rank を選ぶ手動操作は `カスタム販売設定する` から rank のプルダウンを選択する操作であり、観測済みの送信は次の形である。

- endpoint: `/api/v1/lincoln/suggest`
- HTTP method: `POST`
- success HTTP status: `204`
- observed request header names: `accept`、`content-type`、`referer`、`sec-ch-ua`、`sec-ch-ua-mobile`、`sec-ch-ua-platform`、`user-agent`、`x-requested-with`
- observed payload field names: `date`、`rm_room_group_id`、`price_rank_code`、`price_rank_name`
- response body: none
- completion observation: `/api/v3/lincoln/suggest/status` に `reflection_type = CUSTOM`、`before_price_rank_name = 11`、`after_price_rank_name = 10`、`accepted_at`、`completed_at` が反映された。
- current settings observation: `/api/v1/suggest/output/current_settings` の同じ `stayDate x roomGroup` に変更後 rank code / rank name が反映された。

docs へは raw trace、request body 全文、response body 全文、Cookie、token、顧客情報、価格や在庫の非公開データを保存しない。仕様に残すのは endpoint、method、status、header 名、payload field 名、反映確認先、成功 / 失敗分類だけである。

Classic の単一行 rank 調整は parity 対象として維持する。Next の top surface へ再接続する場合も、対象は単一候補の rank 変更だけに限定する。推奨金額、人数別価格、食事条件別価格、プラン別価格、販売停止、在庫、複数行選択、bulk apply、自動反映は対象外である。

RAU の単一行 rank 変更 proposal は少なくとも次を持つ。

- `facilityId`
- `stayDate`
- `asOfDate`
- `generatedAt`
- `roomGroupId`
- `roomGroupName`
- `currentRankCode`
- `currentRankName`
- `targetRankCode`
- `targetRankName`
- `reasonFingerprint`
- `confidenceLevel`
- `disabledReasons`

変更可能にしてよい条件は、次をすべて満たす場合に限る。

- candidate が `active` である。
- action が `raise_watch` または `lower_watch` である。
- current rank code と current rank name が取得済みである。
- recommended rank code と recommended rank name が存在し、隣接 rank 欠落理由がない。
- rank order source が `manual_override` または `settings_screen` である。
- confidence 表示段階が `高` または `中` である。
- diagnostics に `small_capacity`、`capacity_missing`、`group_driven_raise_suppressed` が含まれない。
- write adapter が観測済み provider / endpoint として `/api/v1/lincoln/suggest` を扱える。

2026-07-17 の未公開 Next workspace 案では、候補 task やカレンダーから直接送信しない。選択詳細の `変更内容を確認` で最終確認 region を開き、対象宿泊日、roomGroup、現在 rank、変更後 rank、主要根拠、注意、送信不可理由を表示する。送信不可理由がある場合は最終操作を disabled にし、POST を発生させない。この二段階 UI は prior design evidence であり、Classic の現公開操作を置き換えた契約ではない。

最終確認 region だけに `この内容で変更する` と `確認をやめる` を表示する。`変更内容を確認` は確認表示を開くだけであり、押下後に待っても countdown や timer で POST しない。`この内容で変更する` の明示押下 1 回だけが送信前 guard を開始できる。`確認をやめる`、reload、施設切替、batch 切替、script 再実行では送信しない。

この二段階確認を Next で採用する場合は、Classic の `反映する -> 5 秒 pending -> 自動送信` から明示的に migration する。送信前取消を維持するが、RAU が送信後 rollback または undo を提供することは意味しない。`様子見` と `対応不要` の browser-local decision に対する 5 秒 pending は別契約として維持する。

送信直前には、exact `stayDate x roomGroup` の current settings と rank change status を再取得する。current rank が候補表示時から変わっていた場合、または同じ `stayDate x roomGroup` に候補生成後の rank change status がある場合は送信しない。

候補生成後の rank change status 判定には、選択詳細が参照する候補の `generatedAt` を使う。最終確認を開いた時刻や `この内容で変更する` を押した時刻だけを基準にすると、候補表示から送信操作までの間に Revenue Assistant 標準 UI または別端末で行われた rank 変更を見逃すためである。

`/api/v1/lincoln/suggest/reflection_allow?suggest_calc_datetime=...` は read-only 調査で `is_allowed` を返す候補として確認済みである。ただし、2026-05-29 時点では単一行 custom rank 変更の標準 UI 操作でこの endpoint が送信直前 guard として使われること、また `suggest_calc_datetime` にどの値を入れるべきかは未確認である。したがって RAU は `suggest_calc_datetime` を推測して独自の `reflection_allow` guard を作らない。標準 UI の単一行 custom rank 変更で利用が確認できた場合だけ、送信直前 guard に追加する。

POST 成功後は、adapter の HTTP response だけで成功扱いにせず、可能な範囲で `/api/v3/lincoln/suggest/status` または fresh current settings により反映結果を再確認する。POST 成功後から反映確認が終わるまでは、同じ `facilityId x stayDate x roomGroupId` を `反映確認中` として扱い、同じ宿泊日と部屋タイプに対する追加の rank 変更送信を disabled にする。成功後は current settings cache と rank status cache を破棄し、再取得結果で row を更新する。

2026-05-29 の補完後実確認では、利用者が実務上反映してよい候補を RAU の top list `rank調整` 導線から操作し、`POST /api/v1/lincoln/suggest` が 1 回だけ発生し HTTP `204` を返した。POST 直前と直後に `/api/v1/suggest/output/current_settings` と `/api/v3/lincoln/suggest/status` が取得され、いずれも HTTP `200` だった。利用者は Revenue Assistant 画面上で実際に反映できていることを確認した。この確認中、`/api/v1/lincoln/suggest/reflection_allow` request は発生しなかった。

POST 失敗、送信前 guard 失敗、または送信後の反映確認失敗時は同じ row に要約を表示し、自動再送しない。browser-local に保存してよいのは HTTP status、失敗分類、発生時刻、対象を識別する最小 key だけである。raw response body、credential、非公開データは保存しない。

`RAU-RR-59` の write guard 棚卸しでは、現在の guard を次の段階へ分ける。

- 送信前 guard。candidate が active であること、action が `raise_watch` または `lower_watch` であること、current rank と target rank が取得済みであること、rank order source が `manual_override` または `settings_screen` であること、confidence 表示段階が `高` または `中` であること、送信不可 diagnostics がないこと、provider が観測済み `lincoln_custom_suggest` であることを確認する。さらに送信直前に exact `stayDate x roomGroup` の current settings と rank change status を再取得し、current rank mismatch または候補生成後の rank change を検出したら送信しない。
- 送信開始 guard。最終確認 region の `この内容で変更する` が明示押下された場合だけ POST 処理へ進む。確認 region を開いただけ、待機、reload、施設切替、batch 切替、script 再実行では送信しない。POST は 1 候補につき 1 回だけ実行し、自動 retry はしない。
- 送信後 guard。HTTP status だけで成功扱いにせず、可能な範囲で `/api/v3/lincoln/suggest/status` または fresh current settings を再取得する。POST 成功後から確認完了までは `反映確認中` を row に表示し、同じ `facilityId x stayDate x roomGroupId` の追加送信を block する。反映確認が取れない場合は `reflection_unconfirmed` として row に表示し、成功、未確認、失敗を混同しない。
- 反映未確認時。RAU は rollback または undo を実装済みとして扱わない。利用者には、送信は行われたが反映確認が取れていないこと、Revenue Assistant 標準画面で確認すべき対象日と roomGroup を表示する。
- 失敗時。HTTP status、失敗分類、発生時刻、対象識別 key だけを browser-local に保存してよい。raw response body、request body 全文、Cookie、token、credential、価格や在庫の非公開データは保存しない。

追加 guard の分類:

- 実装必須。反映未確認時の row 表示を、`送信失敗` と区別する。現在の `reflection_unconfirmed` failure class を使い、送信は完了したが反映確認が取れていないこと、Revenue Assistant 標準画面で確認すべき対象日と roomGroup を表示する。
- 実装必須。送信直前と送信後確認の current settings 再取得、rank status 再取得で、HTTP 401 / 403 / その他 HTTP status / network error を別表示する。ログイン切れ、権限不足、サーバー応答失敗、通信失敗を同じ失敗文言にしない。HTTP 401 は再ログイン、HTTP 403 は権限確認、その他 HTTP status は時間を置いた再確認、network error は通信状態確認を表示する。
- 実装済み。成功後に current settings cache と rank status cache を破棄するだけでなく、対象 row の再描画までの間に `反映確認中` を維持する。これは利用者が二重送信しないための UI guard である。
- 実装済み。同じ `facilityId x stayDate x roomGroupId` の pending rank change または反映確認中 rank change がある間は、別の rank 変更 pending を開始できないようにする。これは同じ宿泊日と部屋タイプの二重送信防止であり、複数 row の bulk apply ではない。
- not-now。`/api/v1/lincoln/suggest/reflection_allow` を送信直前 guard に追加すること。単一行 custom rank 変更の標準 UI がこの endpoint を使うことと、`suggest_calc_datetime` の正しい入力値が未確認であるため、推測で実装しない。
- not-now。`POST /api/v1/lincoln/price_ranks`、`POST /api/v1/tema/price_ranks`、`POST /api/v1/neppan/price_ranks` を単一行 rank 変更へ追加すること。これらは一括反映または別 provider の候補であり、今回の観測済み Lincoln custom rank path とは別の調査単位にする。
- 不要。rate limit 回避、bot 検知回避、認証回避、他アカウントまたは他施設へのアクセスを前提にした guard。これらは実装対象ではなく、要望が出た場合は許可された公式 API、partner 契約、手動確認へ切り替える。

`POST /api/v1/lincoln/price_ranks`、`POST /api/v1/tema/price_ranks`、`POST /api/v1/neppan/price_ranks` は、2026-05-29 時点では一括反映または別操作系の候補として扱う。`RAU-RR-51` の単一行 rank 変更では呼ばない。

### Unconfirmed / Investigation Tasks

次は確認済み仕様として扱わず、現在利用可能な browser / API discovery capability を確認した調査 task、または対象を固定した低リスクの手動確認 task にする。

- rank 別、日付別、部屋タイプ別価格表の取得可否。
- Revenue Assistant への rank 反映 API の server-side validation、CSRF、権限差、error response、partial failure response schema、同時更新時の挙動、反映後 rollback 可否。`RAU-RR-51` で `/api/v1/lincoln/suggest` の単一行 custom rank 変更は 1 件だけ実 POST 観測したが、error response、partial failure、権限差、他 provider は未確認である。
- 現在販売中価格の全体像が取れるか。
- プラン別、人数別、食事条件別の価格と rank の関係が取れるか。

## Recommendation Unit

Recommendation の最小単位は `facilityId x stayDate x asOfDate x roomGroupId` とする。UI 上の主単位は `stayDate x roomGroup` だが、保存上は施設と asOfDate を含める。

候補 record は少なくとも次を持つ。

- `facilityId`
- `stayDate`
- `asOfDate`
- `roomGroupId`
- `roomGroupName`
- `currentRank`
- `recommendedRank` or `recommendedRankDirection`
- `recommendedRankUnavailableReason`
- `action`
- `priority`
- `confidence`
- `reasonCodes`
- `reasonFingerprint`
- `diagnostics`
- `status`
- `generatedAt`
- `expiresAt`
- `cooldownUntil`
- `snoozedUntilAsOfDate` or `snoozedUntil`
- `resolvedAt`

初期 type 案:

```ts
type RankRecommendationAction =
  | "raise_one"
  | "lower_one"
  | "keep"
  | "watch"
  | "not_eligible";

type RankRecommendationStatus =
  | "active"
  | "snoozed_by_user"
  | "dismissed_by_user"
  | "resolved_by_rank_change"
  | "expired"
  | "suppressed_by_cooldown";

type RankRecommendationPriority = "high" | "medium" | "low";
```

初期 UI では、`raise_one` と `lower_one` をそのまま命令として見せない。表示名は `上げ検討`、`下げ注意` のように、利用者が Analyze で確認して判断する前提の文言にする。

## User Decisions

first phase の UI は、最低限次の user decision を持つ。

`Analyzeで確認`

- その候補の詳細確認へ進む。
- 初期実装では該当 stayDate の Analyze を開く。
- 後続では、sessionStorage などで pending focus を保持し、対象 roomGroup card を開く、scroll する、highlight する。

`様子見`

- 一時抑制を表す。
- 内部状態は `snoozed_by_user` とする。
- 通常の rank 変更後 cooldown とは別に扱う。
- 一定期間、または条件変化まで active list に再表示しない。

`対応不要`

- より強い抑制を表す。
- 内部状態は `dismissed_by_user` とする。
- 同じ `stayDate x roomGroup x action x reasonFingerprint` では基本的に再表示しない。
- false positive 候補として保存し、後続の scoring 改善に使う。

### User Snooze / 様子見 Cooldown

様子見 cooldown は、rank 変更後 cooldown とは別の user decision lifecycle として扱う。

- LT 帯によって既定期間を変える。
- できれば `最終データ更新` または `asOfDate` 基準で管理する。
- UI は最初から複雑にしない。初期 UI は `様子見` button だけでもよい。
- 内部では、LT に応じた default cooldown を設定する。

再表示条件:

- cooldown が終了した。
- priority が上がった。
- confidence が一定以上上がった。
- 個人需要 pickup が大きく増えた。
- 残室率が閾値を下回った。
- 競合価格が大きく変化した。
- 候補の主因が団体起因から個人起因へ変わった。
- reasonFingerprint が変わった。
- `様子見` または `対応不要` の判断時より、confidence の表示段階が上がった。

### Candidate: Stay Date Weekday Display

- `RAU-UX-135` では、料金調整候補の宿泊日表示へ日本語短縮曜日を追加した。
- 表示例は `2026-06-20（土）` とし、top 候補、rank 変更 preview、競合価格 preview の宿泊日表示は可能な範囲で揃える。
- これは表示契約であり、weekday scoring、candidate scoring、reasonFingerprint、priority、confidence、sort、保存 schema、request 件数、Revenue Assistant write API、rank change payload は変更しない。
- mobile 390px で横 overflow しないことを後続実装時の verify に含める。

### Candidate: Recent Rank Change Soft Cooldown

- `RAU-RR-62` / `RAU-RR-63` では、前回調整から間がない候補を hard hide ではなく表示 lifecycle 層の soft cooldown として扱う。
- 判定単位は `stay date + roomGroup + direction` とする。direction は rank order が解決できる場合だけ、前回 rank change の before / after と candidate action から判定する。rank order が unresolved の場合は同方向とは断定せず、注意表示に留める。
- 期間は 0〜1 日を strong、2〜3 日を medium、4〜7 日を caution とする。strong / medium の同方向候補は初期 `全て` 表示では出しすぎないよう soft cooldown 対象にし、view mode `直近変更` で任意確認できる。
- 重要候補の例外として、high priority かつ confidence 0.6 以上の候補は soft cooldown 中でも初期表示を維持する。前回と逆方向、方向未確定、4〜7 日の caution は完全非表示にしない。
- UI では、前回変更補助表示、状態 badge、title diagnostics、list meta の `非表示 直近変更 n件` で理由を説明する。候補の対象日、部屋タイプ、推奨方向、前回変更からの経過日を確認できるようにする。
- 保存 schema、candidate scoring、priority、confidence、reasonFingerprint、request 件数、Revenue Assistant write API、rank change payload は変更しない。

### Dismiss / 対応不要

対応不要は、一時的な様子見ではなく、同じ根拠での再表示を抑制する user decision として扱う。

- 同じ `stayDate x roomGroup x action x reasonFingerprint` は抑制する。
- 方向、主要根拠、または reasonFingerprint が大きく変わった場合は、再表示候補にできる。
- `対応不要` の判断時より confidence の表示段階が上がった場合は、同じ reasonFingerprint でも再表示候補にできる。ここでいう confidence の表示段階は、workspace に出す `高`、`中`、`低` の段階であり、小数値の細かな増減は直接表示しない。
- 対応不要の履歴は、future scoring で false positive として使えるように残す。

## Priority / Scoring

初期 scoring は別 task で実装する。仕様上の考え方は次の通りとする。

```text
priorityScore =
  demand pace deviation
+ final occupancy expectation
+ capacity / remaining-room urgency
+ LT urgency
+ transient contribution
+ ADR / sales health
+ weekday context support
+ own price position in competitor snapshot
+ historical rank response
- group-driven penalty
- small-capacity uncertainty
- recent rank-change cooldown
- data missing penalty
- historically poor rank-transition response
```

scoring では次を守る。

- `all` が基準より多くても、`group` が主因なら、個人価格 rank の上げ検討は抑制する。
- `transient` または個人需要推定が基準より多いかを重視する。UI 表示では `transient` を「個人」と呼ぶが、core / storage / spec の segment 名は `transient` を正とする。
- 小キャパの roomGroup は、`not_eligible` または低 confidence へ落とす。capacity 3 の roomGroup は一律に除外しない。ただし、remaining rooms が少ない、または稼働率が高い場合でも、`all` または `transient` の reference deviation が正であることを確認できないときは、高優先度の `raise_watch` へ上げず、`watch` / medium と小キャパ確認 diagnostics に落とす。
- reference curve、forecast、capacity、current rank、rank ladder、weekday context、競合価格 snapshot が欠損している場合は、推測で埋めず diagnostics に不足理由を出す。
- 直近に rank 変更がある場合は、同じ方向の recommendation を出し続けないよう cooldown を使う。
- 過去に反応が悪かった rank transition は、priority または confidence を下げる。
- `lower_watch` は、宿泊日まで 30 日以内、稼働率 40% 以下、かつ reference 比較または個人 pace 比較が不足または下振れしている場合に出す。reference 比較または個人 pace 比較で実際の下振れが確認できる場合は、`raise_watch` と同じ `high` priority tier に置き、sort で confidence、宿泊日、roomGroup 名によって比較する。
- `lower_watch` のうち、reference 比較または個人 pace 比較が欠損しているために「下振れの可能性」として出している候補は、`medium` priority に留める。欠損だけを理由に `high` へ上げると、下げ候補の過剰表示になり、実際に下振れしている候補と区別できなくなるためである。
- `priority` は `reasonFingerprint` に含める。したがって、`medium` だった `lower_watch` が下振れ evidence により `high` へ変わった場合は、過去の同一 `stayDate x roomGroup x action` の利用者判断と別 fingerprint になることがある。これは、優先度が変わった候補を再確認できるようにするための挙動である。

forecast の扱い:

- forecast は first wave の必須入力にしない。forecast が欠損しても、reference deviation、capacity、remaining rooms、`all` / `transient` / `group` 分解、直近 rank change、競合価格 snapshot、sales / ADR raw source で候補生成を継続する。
- `RAU-FC-02` で、`docs/spec_002_curve_core.md` の evaluation dataset と `ForecastResult v1 candidate` を proposed contract として確定した。forecast を scoring へ接続する場合は、この contract に従い、実データ評価後に priority / confidence の補助として使う。
- forecast を接続する場合は、`scope="roomGroup"`、`segment="transient"` を個人向け rank 判断の主入力候補にする。`segment="all"` は全体着地見込み、`segment="group"` は団体起因の抑制条件と diagnostics に使う。
- forecast 欠損時、reference curve 欠損時、sourceCount 不足時、capacity 不足時、`0日前` / `ACT` 分離制約がある場合は、推測で補完せず diagnostics に残す。
- `RAU-FC-05` では、`booking_curve_raw_source:v2` の roomGroup response に含まれる rooms 系列から `ForecastResult v1 candidate` を生成し、forecast signal を rank recommendation の priority / confidence 補助へ接続する。
- `RAU-FC-05` の forecast 接続は、追加 API 取得を行わない。候補生成時に保存済み raw source の `transient` 系列を主入力にし、同じ response 内の `last_year_room_sum`、`two_years_ago_room_sum`、`three_years_ago_room_sum` から raw history reference を作る。raw history reference は、公式な BCL-tuned reference curve ではなく、top list scoring の補助 signal を作るための内部入力である。raw history reference の `ACT` は、同じ raw source 内で `0日前` の過去年平均が取れる場合だけ作る。`0日前` が取れない場合は final rooms を推測補完せず、forecast 欠損として diagnostics に残す。
- live の将来 stayDate では `actualFinalRooms` が未確定であるため、`actual_final_missing` は evaluation dataset 上の除外理由として残す。一方で、live scoring の forecast 生成では、`actual_final_missing` だけを blocking missing reason として扱わない。`observed_prefix_missing`、`future_info_required`、`room_group_id_missing`、`segment_unknown` など、入力として必要な条件を満たさない場合は引き続き forecast 欠損として diagnostics に残す。`act_not_separated` は live scoring では警告として diagnostics に残し、後続の評価や閾値調整で確認する。
- forecast signal は `high_occupancy`、`low_occupancy`、`neutral` の内部分類として扱う。top list には `predictedFinalRooms`、`expectedOccupancyRatio`、予測曲線などの数値を表示しない。主要根拠に出す場合も、`着地見込み高`、`着地見込み低` のような非数値の要約に留める。
- forecast signal は候補 action を単独で決めない。既存の reference deviation、capacity、remaining rooms、LT、`transient` / `group` 分解で決まった action に対して、priority と confidence を小さく補正する。forecast が欠損している場合は、既存の reference deviation scoring を継続する。
- `snoozed_by_user`、`dismissed_by_user`、`resolved_by_rank_change` は、初期評価では真の正解ラベルではなく evaluation proxy として扱う。`snoozed_by_user` は false positive ではなく一時判断ログである。

sales / ADR health の扱い:

- sales / ADR health は first wave の必須入力にしない。sales / ADR が欠損しても、reference deviation、capacity、remaining rooms、forecast signal、rank change history、user decision cooldown による候補生成を継続する。
- sales / ADR health は `booking_curve_raw_source:v2` の roomGroup response から作る。追加 API request は行わない。候補生成時は `RAU-SALES-03` の `buildSalesAdrInputFromBookingCurveResponses()` を使い、`scope="roomGroup"`、`segment="transient"`、`asOfDate` 時点の最新 observation を current とする。
- reference は同じ raw source の latest point に含まれる `last_year_*`、`two_years_ago_*`、`three_years_ago_*` の平均を使う。これは top list scoring の補助 signal を作るための内部比較であり、正式な売上予測や価格弾力性評価ではない。
- 初期 signal は `adr_down`、`sales_down`、`adr_and_sales_down`、`neutral` とする。ADR は current ADR が reference ADR の 95% 以下、sales は current sales が reference sales の 90% 以下の場合に弱含みとして扱う。
- reference が欠損している場合、reference が 0 で比率比較できない場合、current sales / ADR が欠損している場合は、該当 signal を推測で補完しない。候補には diagnostics を残し、既存 scoring を継続する。
- sales / ADR health signal は候補 action を単独で決めない。`raise_watch` では弱含み signal を confidence の抑制として使い、作業順が「上げてよい候補」と誤読されないよう priority を最大 `medium` まで下げる。`lower_watch` では confidence の補強として使う。`watch` では近い LT の場合だけ priority / confidence を小さく補正する。
- top list には ADR、sales、比率、金額を直接表示しない。主要根拠に出す場合も、`ADR弱含み`、`売上弱含み`、`ADR・売上弱含み` のような非数値要約に留める。
- `neutral` は内部 diagnostics として残してよいが、候補行の主要根拠を増やす目的では表示しない。実データでの発火率と false positive は後続 task で確認する。
- sales / ADR health の `asOfDate` 比較では、`YYYYMMDD` と `YYYY-MM-DD` を混在させない。`booking_curve_raw_source:v2` の point date、`SalesAdrObservation.observedDate`、rank recommendation の `asOfDate` は比較前に同じ日付形式へ正規化し、asOfDate より後の将来 observation を current として使わない。
- top list 候補の `booking_curve_raw_source:v2` coverage を増やす場合は、既存 warm cache の queue 内にある `currentRaw x roomGroup` task を、表示中の top candidates と一致する `stayDate x roomGroupId` から先に処理してよい。この優先化は既存 task の並び替えであり、対象日付範囲、request 件数、request 間隔、run limit、cooldown、重複排除、既存 raw source skip を変更しない。hidden tab 中の取得継続は、`候補データ優先取得` strip の `非表示中も取得` が ON の場合だけ許可する opt-in であり、既定はタブ非表示時に一時停止する。優先 task を新規取得した場合は、top list が保存済み raw source を読めるよう、calendar sync を強制再実行してよい。

weekday context と競合価格内自社料金位置の扱い:

- rank order は、manual override、Revenue Assistant 設定画面の保存済み順序、数値 rank 名 fallback、unresolved の順で解決する。曜日別関係と競合価格内の自社料金位置は、rank order source にはしない。
- 理由は、rank rule が企業またはホテルごとに異なるためである。rank 名は数字系、ローマ字または英字系、記号混在系のいずれもあり得る。同じ表記系でも、高ランクから低ランクへ進む運用と、低ランクから高ランクへ進む運用の両方があり得る。曜日別の rank 使い分けや競合価格との関係も、施設固有の運用であり、上下関係を安全に断定する source にはならない。
- 大国町では、Revenue Assistant 設定画面の `料金ランクの並び順` が高ランクから低ランクへ `1` から `20` の順に並んでいる。この施設では `1` が最高ランク、`20` が最低ランクである。RAU はこの順序を `settings_screen` source として使い、必要なら利用者が manual override で変更できる。
- 曜日別関係は、rank order の推定ではなく、同じ曜日または近い営業文脈の需要差を見て、既存 action の priority / confidence を小さく補正する入力にする。初期実装の比較単位は `facilityId x stayDate x asOfDate x roomGroupId x weekday` とし、既存 `booking_curve_raw_source:v2`、reference curve、同曜日 raw source から取れる範囲に限定する。追加 API request、祝日 API、未確認 calendar API は first implementation では使わない。
- weekday context の初期 signal は、`weekday_reference_supports_raise`、`weekday_reference_supports_lower`、`weekday_reference_neutral` の内部分類候補とする。top list へ表示する場合は、数値を出さず `同曜日強め`、`同曜日弱め` のような非数値 reason に留める。
- weekday context が欠損している場合、source count が少ない場合、祝前日または連休の扱いを確認できない場合は、signal を推測で補完しない。diagnostics は `weekday_context_missing`、`weekday_reference_source_count_low`、`holiday_context_unconfirmed` を候補にする。
- 競合価格内の自社料金位置は、保存済み `competitor-price-snapshots` の最新 snapshot を使う。初期比較単位は `facilityId x stayDate x conditionSignature x fetchedAt x guestCount x jalanFacilityRoomType? x mealType?` とし、同じ snapshot 内の自社最安値と競合施設ごとの最安値を比較する。検索条件 signature、取得時点、競合施設集合が違う snapshot を同じ比較単位に混ぜない。
- `conditionSignature` には、宿泊日、人数範囲、競合施設 `yad_no` 集合、食事条件、プラン名条件、部屋タイプ条件が入る。したがって、競合施設の入れ替え、部屋タイプ別 snapshot、食事条件違いは、同一比較として扱わない。
- 競合価格内自社料金位置の初期 signal は、`own_price_low_against_competitors`、`own_price_near_competitors`、`own_price_high_against_competitors` の内部分類候補とする。金額、差額、比率は top list に直接出さない。
- `own_price_high_against_competitors` と `own_price_low_against_competitors` は、Revenue Assistant の roomGroup と競合価格 response の `jalanFacilityRoomType` または `jalan_room_types[]` を対応づけられる確認済み source が見つかるまで、候補方向を反転させる主因にはしない。候補の diagnostics には `competitor_price_room_group_scope_unconfirmed` と比較可能人数を残し、後続評価で発火分布を確認できるようにする。
- 競合価格内自社料金位置は、`raise_watch`、`lower_watch`、`watch` の action を単独では変更しない。`RAU-RR-53` では、宿泊日まで 30 日以内、かつ人数 1 から 4 のうち比較可能な人数が 2 つ以上ある場合だけ、小さな confidence 補正として使う。自施設最安値が競合中央値の 95% 以下なら `相場より安め`、105% 以上なら `相場より高め` とし、候補の方向と整合する場合は confidence を最大 `+0.04`、逆向きの場合は confidence を最大 `-0.04` とし priority を最大 `medium` に抑える。競合価格だけで `raise_watch` と `lower_watch` を反転させず、競合価格だけで新規候補を作らない。
- 競合価格 snapshot がない場合、自社 plan がない場合、比較対象の競合 plan がない場合、同じ条件 signature の snapshot がない場合、部屋タイプまたは食事条件が一致しない場合は、signal を推測で補完しない。diagnostics は `competitor_price_snapshot_missing`、`competitor_price_own_missing`、`competitor_price_comparable_plan_missing`、`competitor_price_condition_mismatch`、`competitor_price_competitor_set_missing` を候補にする。
- 競合価格 snapshot は、取得済みデータを使う。rank recommendation scoring のために、未確認 request 範囲、取得頻度、対象日付範囲、background queue の上限を増やさない。
- `RAU-RR-18` の初期実装では、weekday context は `stayDate` から `-14日`、`-7日`、`+7日`、`+14日` の同曜日候補を作り、`asOfDate` 時点で未来または当日の候補だけを使う。各候補の保存済み `booking_curve_raw_source:v2` roomGroup response から `transient.this_year_room_sum` を読み、2 件以上の比較値がある場合だけ current transient rooms と平均を比較する。current が平均より 1 室以上かつ 115% 以上なら `weekday_reference_supports_raise`、平均より 1 室以上低く 85% 以下なら `weekday_reference_supports_lower`、それ以外は `weekday_reference_neutral` とする。
- `RAU-RR-18` の初期実装では、競合価格内自社料金位置は `stayDate` ごとの最新保存済み snapshot を使い、同じ snapshot 内の人数 1 から 4 の自社最安値と競合施設ごとの最安値中央値を比較する。`RAU-RR-20` の read-only 確認では、Revenue Assistant の roomGroup と `jalan` 側部屋タイプを対応づける明示 field が確認できなかった。そのため、`RAU-RR-21` では `自社安め` / `自社高め` を top list の主要 reason と confidence 補正に使う挙動を止め、diagnostics に `competitor_price_room_group_scope_unconfirmed` を残す形へ弱めた。`RAU-RR-53` では、利用者が直近日程の相場感を候補判断に使いたいという方針を出したため、30 日以内かつ比較可能人数 2 つ以上に限定し、補正幅 `+0.04 / -0.04` 以内の小さな scoring support として再接続した。

## Rank Response / Elasticity

厳密な価格弾力性は、価格変化率が取れないと算出できない。rank change history だけで最初に評価できるのは、`rank response` または `ランク反応度` である。

実価格、または rank price table が取得できるようになった場合、rank response を価格弾力性へ拡張できる。ただし first phase では、価格弾力性という用語を厳密な意味で使わない。

rank response の評価対象:

- rank transition: `beforeRank -> afterRank`
- roomGroup
- stayDate
- LT at change
- capacity
- current all / transient / group rooms
- sales / ADR
- competitor snapshot

結果指標:

- 変更後 1 日 pickup。
- 変更後 3 日 pickup。
- 変更後 7 日 pickup。
- final rooms。
- final occupancy。
- ADR。
- sales。
- RevPAR 相当。
- net pickup。

反実仮想の初期候補:

- 直近型 reference curve に対する変更後 pickup 差分。
- 季節型 reference curve に対する変更後 pickup 差分。
- 同曜日、同 LT、同 roomGroup、同 pace 帯で rank change がなかった近似日との比較。
- 変更前 pace trend からの外れ。

rank response dataset の first contract:

- grain: `facilityId x stayDate x roomGroupId x rankChangeEvent`。
- rank change event は `/api/v3/lincoln/suggest/status` の `date`、`rm_room_group_id`、`before_price_rank_name`、`after_price_rank_name`、`accepted_at`、`completed_at`、`reflector_name` を入力にする。
- rank change timestamp は、初期実装では `accepted_at ?? completed_at ?? suggest_calc_datetime` を使う。複数 event が同じ `stayDate x roomGroupId` にある場合は、event ごとに別 record とし、同一 window の重なりは diagnostics に残す。
- LT at change は `stayDate - rankChangeDate` で計算する。timestamp が日付化できない場合は `lt_missing` とする。
- booking curve input は `booking_curve_raw_source:v2` を第一候補にし、`all`、`transient`、`group` の rooms、sales、ADR を event 前後の asOfDate で読む。sales / ADR の field 解釈、0 室、売上 0、ADR null、API ADR と計算 ADR の優先順位は `docs/spec_002_curve_core.md` の Sales And ADR Extension に従う。
- result window は、変更後 1 日、3 日、7 日、ACT または最終観測日を候補にする。該当 asOfDate の raw source がない場合は、推測補完せず `post_window_missing` を出す。
- baseline は、直近型 reference curve、季節型 reference curve、同曜日・同 LT・同 roomGroup・同 pace 帯の非変更日、変更前 pace trend の順に候補とする。どの baseline を使ったかを `baselineKind` として残す。
- output は、`pickupRooms`、`transientPickupRooms`、`groupPickupRooms`、`adrChange`、`salesChange`、`revparLikeChange`、`netPickup`、`baselineDelta`、`diagnostics` を持つ。
- 実価格または rank price table が取れるまで、価格変化率や価格弾力性は出力しない。`rank response` は rank transition 後の需要、ADR、sales の反応を表す分析用 dataset とする。

Analyze試験表示の廃止 (`RAU-RR-64`, `RAU-UX-169`):

- `RAU-RR-64`で追加したevent別`調整後のペース`は、履歴件数に比例して肥大化し、booking curve、rank marker、Tooltip、折りたたみrank履歴と重複するため、standalone / embeddedの双方で表示しない。
- event別pace評価と方向解釈をruntime view modelから外し、その目的だけで開始していた`GET /api/v1/rank_sequences`もAnalyze表示時に実行しない。既存rank status最大1 GET、rank marker / Tooltip / detailsを維持する。`RAU-UX-170`以降、optional `reflector_name`はpage-memoryのTooltip / aria labelだけで表示できるが、details表、storage、console、diagnostics、rank-learning DBへは渡さない。
- `RAU-RR-64`の表示廃止は`RAU-RR-66`のsanitized rank-learning DB、coverage、episode modelを削除または移行する理由にしない。次回判断に使う傾向はevent全件の再掲ではなく、guard済みの集約として`RAU-RR-67`で扱う。

次回調整の期待値へ進む学習coverage slice (`RAU-RR-66`):

- 主な問いは、1件ずつのrank変更を振り返ることではなく、調整候補room groupについて、隣接rankへ動かした過去の類似episodeから3日後 / 7日後の個人予約反応を将来示せるかである。過去event全件は再掲せず、個別確認はbooking curveのrank marker / Tooltip / detailsへ集約する。
- first sliceは期待値、確率、推奨rankの妥当性を表示しない。既存Top calendarが可視範囲へ最大1 GETするrank status responseを、facility label guard、valid facility / as-of / visible range、current generation、document visibleが揃った場合だけ再利用し、追加のrank status / rank sequence / booking curve GETを開始しない。writerはtransport、`fetch`、Revenue Assistant writeを持たず、保存失敗をcalendar表示、booking curve取得、既存rank badgeの失敗へ広げない。
- 保存先はNext専用IndexedDB `revenue-assistant-next-rank-learning` version 1とし、object store `rank-events`と`rank-status-coverages`を新設する。既存Next / Classic DBのversion、store、record、retentionは変更しない。新規DBなので既存data migrationと一括copyは行わない。code rollbackはcapture writer / readerを外してDBをinertに残し、既存recordを自動削除しない。DB削除は将来の明示操作だけにする。
- `rank-events`は、`facilityId`、`stayDate`、`roomGroupId`、`reflectedAt`、`reflectedDate`、`daysBeforeStay`、`beforeRankName`、`afterRankName`、`capturedAt`、`sourceRangeFrom`、`sourceRangeTo`、schema version、deterministic record keyだけを保持する。`rank-status-coverages`は、`facilityId`、`asOfDate`、`rangeFrom`、`rangeTo`、`capturedAt`、有効event件数、不正event件数、schema version、deterministic record keyだけを保持する。`reflector_name`、room名、raw response / 未知field、request / response body、HAR、価格・在庫、予約・顧客情報、Cookie、token、credentialは取り込まない。
- 同じpayload / visible rangeの再取得はdeterministic keyとIndexedDB `add` constraintで重複保存しない。施設単位Web Lock内の1 readwrite transactionでevent / coverageをaddし、施設最大4,096 event、coverage最大120 recordを超えた古いNext recordだけをpruneする。保存batchは有効event 512件以下に固定し、上限超過payload、facility不一致、range外stay date、不正timestamp / room ID / rank型、aborted / stale generation、invalid root、401 / 403 / 429ではwrite 0とする。
- coverage recordは「そのrangeのresponseをruntime validationできた」ことだけを表す。event 0件、特定stay dateやroom groupのevent欠損を、`rank変更なし`、据え置き、complete historyへ読み替えない。no-change controlは、endpointのpagination / retention / filterを含む完全性、日次current rank snapshot、前後同rank、評価窓内eventなし、変更前pace / LT / 曜日 / capacityの比較可能性が別decisionで確認されるまでdisabledとする。
- pure coverage modelはrank ladderの高rankから低rankへの配列順でindex差が1のeventだけを隣接1段変更として採用する。同じfacility / room group / reflected date / directionで連続するstay dateを1 adjustment episodeへまとめる。同じ日に複数roomまたは複数stay dateを調整した場合、stay date member数やepisode数を独立事例数とせず、facility + reflected dateを同じdecision clusterとして数える。
- 3日後 / 7日後の結果は、変更日のexact `transient.this_year_room_sum`と変更日 + 3 / 7日のexact値の差とする。start / end欠損は補間せず、endがanalysis as-ofより未来、宿泊日後、または評価窓内に次のrank変更がある場合をpending / censored / excludedに分ける。同一room / 同一日に複数rank変更があり日次curveでは分離できないcase、rank順未確認、2段以上の変更も別diagnosticへ分ける。キャンセルを含む負のpickupは0へ丸めない。
- 最初のsanitized coverage reportは、独立decision cluster数、stay date member数、room group / transition別episode、3日 / 7日exact coverage、censor / exclusion内訳、no-change controlを有効化できない理由を返す。利用者向け期待値の件数guard、同room group不足時のfacility fallback、matching距離、確度、中央値 / 中央50%範囲は実分布を確認する後続`RAU-RR-67`で固定する。policy未確定時は期待値を出さず`判定材料不足`とする。
- このsliceは過去のrank変更後に観測されたassociationを準備するもので、因果効果、成功率、価格弾力性、ADR / sales / RevPAR / 利益、推奨金額、どの1段も同じ効果とは主張しない。current-rank日次snapshot、backgroundでの過去rank取得、未確認API、Revenue Assistant write、自動 / 一括反映、`RAU-RR-65`のdry-runは含めない。

開発用rank range capability probe (`RAU-WC-34A`):

- 目的は`RAU-WC-34`の取得方式を実装前に判断することであり、通常画面の半年取得機能ではない。既存`NextReadTransport`の`rank-status`だけを使い、直接API navigation、CDP、別domain、独自header、未調査endpoint、安全制限の迂回を行わない。
- Top routeでexact query `ra_next_live_check=rank_status_range`がある場合だけ開発harnessを表示する。queryだけでは通信せず、明示button操作後に1 page session 1回だけ起動する。JST当日をrange startとし、31 / 62 / 93 / 184日をstart含みで直列照会する。追加GETは最大4、同時通信0、各request timeoutは10秒とする。通常queryなし、Analyze、monthly routeではrootと追加GETを0にする。
- document hidden、Top route離脱、明示abort、transport error、401 / 403 / 429 / 5xx、response root不一致、invalid event 1件以上、pagination evidence、event総数512件以上、2 window目以降のcoverage unchanged / contractedで停止し、残りwindowは`未実行`のまま扱う。ignoredは変更前後rankがともにnullの既存parser意味、valid / invalidは`RAU-RR-66` capture parserと同じdate、room group、timestamp、rank型、range、as-of、0〜360日前contractで数える。
- count-only summaryはrequested days、request outcome / error classification、latency、response / valid / invalid / ignored件数、一意stay date数、requested startからのcoverage最小 / 最大offset、pagination evidence、truncation suspected、root validityだけを返す。長いwindowで最大coverage offsetが増えなければ、event件数だけ増えてもcoverage unchangedとして停止する。ただし512件またはpagination evidenceを伴わない限りserver truncationとは断定せず、判断は`INSUFFICIENT`とする。
- summaryと結果一覧はharnessのpage memory / DOMだけに置き、reload、tab close、route離脱で破棄する。raw response、担当者名、施設ID、room group実値、価格、個別event、timestamp一覧、authorization / Cookie / headerを返却型、DOM、IndexedDB、localStorage、sessionStorage、repo、console、performance marker、通常diagnosticsへ含めない。Revenue Assistant writeは0とする。
- probe未起動時のTop / Analyze request count、既存可視range rank status最大1 GET、表示、storage、writeを変更しない。live gate後は`GO_SINGLE_RANGE / GO_BATCHED / NEED_PAGINATION / INSUFFICIENT / STOP`の判断と実行済みwindowだけを正本へ残し、実件数はcommitしない。productionの単一range、分割、pagination、画面外prefetchは`RAU-WC-34`の別decision / 別変更集合とする。rollbackはentryからharness起動を外すだけで、migrationや既存data削除を必要としない。

次回調整の期待反応UI target (`RAU-RR-67`):

- `RAU-RR-66`の実分布から件数guard、matching距離、facility fallback、確度を固定できた場合だけ、Analyze上部へ選択中stay date / room groupの短い判断要約を置く。表示語は命令形の`上げるべき / 下げるべき`ではなく、`上げ検討 / 下げ注意 / 維持 / 判定材料不足`とする。
- rank順と隣接候補を確認できる場合だけ、rank変更UI付近へ`現rank -> 候補rank（1段）`を表示する。first phaseは隣接1段に限定し、根拠なく複数段の移動数を提案しない。rank順、current rank、期待値guardのいずれかが不足する場合は候補rankを出さない。
- 要約は3日 / 7日の期待レンジ、独立decision cluster数、same-room / facility fallback、試験確度、主な注意へ絞り、過去event cardを並べない。詳細確認はbooking curveへ、実変更は明示2段階の単一候補rank変更UIへ分け、同じ説明を両方へ重複表示しない。
- first live distribution gateでは、同一room group・transitionについて3日 / 7日の双方でobservedな独立decision clusterが3件以上あることを、UI実装可を意味しない最低停止線とする。いずれかのhorizonが3 cluster未満なら必ず`判定材料不足`とし、候補方向・期待レンジを出さない。このpre-filterを通過しても、matching距離、same-roomからfacility fallbackする条件と上限、1 cluster依存上限、censor / exclusion上限、確度を実分布で固定し、future leakageを拒否するbacktestとfixed scenario testを通すまではUI実装へ進めない。RR-66 reportの`minimumSamplePolicy: "not-fixed"`はcapture / coverage層が表示policyを所有しない境界として維持し、停止線と後続policyはRR-67の別layerで評価する。
- 後続policyでは、各cluster内の同一horizonにある複数stay dateのpickupをcluster中央値へ畳む。cluster中央値または全cluster中央値が0、leave-one-cluster-outで残りcluster中央値の符号が全体と不一致、片方のhorizonだけobserved、censor / exclusion率が未固定または上限超過の場合は`判定材料不足`とする。偶数clusterの中央値、同率、cluster内の符号割れ、3日 / 7日の対象cluster集合、matching / fallback、censor / exclusion上限の最終定義はfixed scenario testと同じ変更集合で確定し、未確定の間はno-goを維持する。

宿泊日単位の調整効果レビュー (`RAU-RR-68`):

- 目的は、次回調整の期待値を推定することではなく、取得範囲内の実績について「どの宿泊日の、どの調整後に、個人予約の増え方がどう変わったか」をTopで俯瞰することである。単一事例でもexactな前後値があれば表示でき、`RAU-RR-67`の件数guardや期待値policyには依存しない。一方で、因果効果、成功率、価格弾力性、推奨rank、推奨金額とは呼ばない。
- 変更日をJST日付`t`、比較日数を`h = 3 / 7`とし、個人予約の変更前ペースを`transientRooms(t) - transientRooms(t-h)`、変更後ペースを`transientRooms(t+h) - transientRooms(t)`、ペース変化量を`変更後ペース - 変更前ペース`で計算する。各点は同じfacility / stayDate / roomGroup / exact as-ofの`booking_curve_raw_source:v2`だけを使い、欠損補間、別room / hotel scope代用、0への丸めを行わない。キャンセルを含む負のpickupも符号を保持する。
- event timestampは既存rank response契約と同じ`accepted_at ?? completed_at ?? suggest_calc_datetime`を使う。`t-h / t / t+h`のいずれかが欠ける場合は`missing`、`t+h`がanalysis as-ofより未来なら`pending`、評価窓内に次のrank変更がある場合は`censored`、同一room / 同一日に複数変更があり日次curveで分離できない場合は`excluded`とし、比較可能な`ready`へ混ぜない。
- 閉じた宿泊日行の集計は、filter適用後の各`stayDate x roomGroup`で最新の有効event 1件だけを対象にする。これにより、同じ部屋タイプの再調整を同一宿泊日の合計へ二重計上しない。後続eventがfilter外でもcensor判定には使う。展開後は、現在の取得範囲で有効な全eventを標準room scope順、同一room内は新しい変更順で確認できるようにする。`全履歴`やendpoint上の完全性は主張しない。
- 宿泊日行は、集計対象room数、比較可能room数、担当者、rank方向の`上げ n / 下げ n / 方向未確認 n`、選択中の3日または7日の変更前ペース合計、変更後ペース合計、ペース変化量合計を持つ。rank方向は既存rank order contractから解決し、順序未確認をrank名の見た目だけで推測しない。合計値には選択中horizonで`ready`なroomだけを含め、`比較可能 n / 対象 m`を併記してcoverage不足を隠さない。選択中horizonが未readyの場合に別horizonの値を代用しない。
- 親行へ採用したeventのJST日付の最小〜最大を調整日範囲、異なるevent timestamp数を調整タイミング数として表示する。同一timestampで複数roomを調整した場合は1 timingと数え、部屋別の異なるevent基準を合算する指標名は`部屋別ペース変化の合計`とする。採用eventのLT範囲も表示するが、LT補正や成功判定には使わない。
- 担当者は現在のrank status responseにあるoptional `reflector_name`をtrimしてpage memoryだけで使い、欠損時は`担当者不明`とする。親行の`担当者判明 n / 対象 m`はcurrent filter後に親行へ採用された1 room 1 eventを分母とし、過去eventの重複を数えない。担当者filter候補の件数は、ほかのfilter適用後にその候補を選ぶと残る一意な`stayDate x roomGroup`数とし、raw event数にしない。展開履歴のcoverageを示す場合は`履歴event`と明記して親行coverageと混ぜない。
- `RAU-RR-66`のsanitized store、booking curve source、console、performance marker、diagnostics、pending focus payloadへ氏名を保存しない。sessionをまたぐ担当者分析や氏名の永続保存が必要になった場合は、利用目的、保存範囲、保持期間、削除方法を別decisionで承認する。
- first sliceの対象は現在Topで可視な標準calendar rangeとし、既存の可視range rank status最大1 GETの結果と保存済みbooking curve sourceだけを再利用する。過去rangeの自動探索、画面外半年prefetch、追加rank status / rank sequence / booking curve GET、新規storage、raw response保存、Revenue Assistant writeは追加しない。保存済み根拠が増えた場合は同じ可視contextの該当行だけを再計算し、calendar cueやAnalyze foregroundを待たせない。
- pure modelはtransport、DOM、storageを所有せず、rank eventの正規化、filter、最新event選択、前後ペース計算、state分類、宿泊日集計、sort keyを共有する。viewはそのmodelを使い、同じ計算や方向判定を親行と展開行へ個別実装しない。
- Topの絞り込みには、選択中horizonの最新eventに対する`意図 / 次アクション`を追加する。値は`意図と同方向・様子見`、`意図と逆方向・追加確認`、`変化なし・反応確認`、`判定材料待ち`の4分類とし、最新event選択後に適用する。既存の`観測状態`は削除せず、`意図 / 次アクション`より後ろへ移して、判断結果から必要時に観測理由を掘れる順序にする。filter後も親行は各`stayDate x roomGroup`の最新event 1件だけを集計し、過去eventへfilterを当てて親行を復活させない。
- Analyze販売設定では、Topと同じpure modelで選択宿泊日・room groupのrank eventを評価し、初期契約と同じ7日比較を明示する。上部の`ランク変更履歴`は各roomの最新eventを横断比較する`意図`と`次アクション`の文字付きtagを表示する。各room cardは、最新変更日・rankの下かつbooking curve開閉buttonより前に、そのroomの同じ最新7日判定を常時表示し、booking curveを開かなくても次の確認要否を判断できるようにする。展開後は最新eventの要約tagと、折りたたみ履歴内のevent別判定で根拠を確認できるようにする。desktopでは販売室数summaryとroom判定を同じ段の左右へ置き、390pxでは縦積みにして横overflowを出さない。rank statusが未展開roomのcurrent summaryより後に完了した場合も、room cardを開かず、保存済みcurrent-only recordから全roomのassessmentを再評価して上部tagとroom card tagを確定表示へ進める。この収束のためにfull reference読込、追加GET、room cardの自動展開を行わない。3日へ自動fallbackせず、7日が未readyなら`判定材料待ち`のまま理由を示す。
- Analyzeの同日複数event判定は、既存のmarker / 履歴表示用daily dedupeとは別に、page memory上のvalidated event全件をpure modelへ渡して`excluded`を維持する。担当者名は従来どおりpage memoryの表示だけに使い、storage、console、diagnostics、performance marker、pending focusへ追加しない。Analyze表示のための追加GET、rank sequence取得、新規storage、chart dependency、Revenue Assistant writeは追加しない。
- `Analyzeで確認`の展開行focusは、氏名を含まない`stayDate + roomGroupId + reflectedAt + beforeRank + afterRank`からdeterministic event keyを作り、既存pending focusへ追加する。pending focusは`sessionStorage`だけで単発利用し、対象Analyzeで消費後に削除する。別日付、別room、stale eventには適用せず、eventが見つからない場合は通常Analyzeを壊さず対象room cardのopen / scroll / highlightへfallbackする。親行で対象roomが複数なら日付と対象room一覧までをfocusし、単にAnalyze routeを開くだけで完了扱いにしない。
- runtime実装は、公開Next `0.2.0.45`の`RAU-WC-35` live gateと、`RAU-PERF-27`のinstalled version / marker source revision / `curveBuild` / Long Task baselineをfresh取得した後に開始する。接続不能または証拠不足の場合は、原因と未確認範囲を残してruntime実装を開始しない。

推奨 rank 算出の first contract:

- current rank は `/api/v1/suggest/output/current_settings` の `latest_current.price_rank_code` / `price_rank_name` を第一候補にする。
- rank ladder は `/api/v1/rank_sequences` の `price_rank_code` と `price_rank_name` を使う。`default_sequence` は名前順初期化用の値であり、rank 上げ / 下げ方向には使わない。
- rank order source は `numeric_rank_name`、`settings_screen`、`manual_override`、`unresolved` のいずれかとして record へ残す。
- 利用者が manual override を保存した場合は、保存された高ランクから低ランクへの順序を source `manual_override` として最優先する。manual override は browser-local 保存に限定し、Revenue Assistant の rank 設定へ write しない。
- rank の上下関係が現在の推定または設定画面順序と逆の施設では、利用者が現在の入力順を逆順にして manual override として保存できる入口を持つ。この入口は browser-local の RAU override だけを変更し、Revenue Assistant の設定画面の並び順は変更しない。
- manual override の入力が保存できない場合は、件数、未確認 token、重複 token、不足 rank のうち判定できた理由を status に表示する。これは利用者が入力を修正するための補助であり、rank order の自動確定 source は変更しない。
- 保存済み manual override が現在の rank ladder と一致しない場合は、その override を使わず、設定画面順序、数値 rank 名 fallback、unresolved の順へ戻す。この場合は status に保存済み手動順序を未使用にした理由を表示する。RAU は保存済み override を自動削除しない。
- manual override がない場合は、`/api/v1/rank_sequences` の配列順を、Revenue Assistant 設定画面 `料金ランクの並び順` の保存済み順序として使い、source `settings_screen` とする。大国町ではこの設定画面が高ランクから低ランクの順に `1` から `20` へ並んでいる。
- 設定画面の保存済み順序が取得できない場合だけ、rank 名がすべて整数として読めるなら、rank 名の数値昇順を高ランクから低ランクへの fallback 順序として推定し、source を `numeric_rank_name` とする。この fallback は、すべての施設で数字が小さいほど高ランクであると断定するものではない。
- rank 名は企業や施設により、数字系、ローマ字または英字系、記号混在系のいずれもあり得る。同じ表記系でも高低が逆になる運用があり得るため、名前パターンだけで `settings_screen` と同等の確定 source にはしない。ローマ字または英字順、記号の有無、曜日別販売傾向、競合価格内の自社料金位置は、rank order source としては使わない。
- 追加の推定ロジックを設計する場合は、推定できるかどうか、どの source を使ったか、利用者が任意変更できるかを UI と diagnostics で区別する。推定値は、`manual_override` と `settings_screen` を置き換えるものではない。
- `raise_watch` では current rank の 1 つ高い rank を、`lower_watch` では current rank の 1 つ低い rank を、first wave の隣接 `recommendedRank` として扱う。
- 方向確認後も、first wave の recommendedRank は隣接 rank のみに限定する。2 段階以上の rank 移動、価格差最大化、売上最大化 rank の直接提示は行わない。
- current rank が欠損する場合、rank ladder に current rank code が存在しない場合、rank order を推定できない場合、または隣接 rank が存在しない場合は、`recommendedRank` を null にする。
- 隣接 rank が存在しない理由が rank ladder の端である場合、workspace の task または選択詳細には `上限ランク: 上げ余地なし` または `下限ランク: 下げ余地なし` を表示する。rank ladder が取れない、または current rank code が ladder に存在しない場合は、原因を diagnostics に残し、従来どおり `上げ検討` / `下げ注意` の direction 表示に戻す。
- rank price table または実販売価格が取れるまで、recommendedRank から推奨レート金額を導出しない。

## UI Contract

### Top

#### 調整前後レビュー (`RAU-RR-68`)

- 標準calendarの直後、`基準日から似た日を探す`より前へ、初期表示で宿泊日summaryを確認できる`調整前後レビュー`を置く。標準calendar、標準toolbar、標準日付操作、月送り、黒い値、青い`団n`、前回調整cueのgeometryと操作を変更しない。
- 親行は宿泊日単位で、宿泊日・曜日、調整日範囲、調整タイミング数、LT範囲、担当者coverage、対象room数、rank方向count、選択中horizonの変更前ペース・変更後ペース・部屋別ペース変化の合計、観測状態を表示する。変更前はgray、変更後はblueの同一尺度barと数値を併用し、正負の符号を残す。rank上げとペース増加はblue系、rank下げとペース減少はorange系、0・方向未確認・判定材料待ちはgray系のtoneにし、矢印、符号、状態文を必ず併記する。green / redで成功・失敗を意味付けず、hoverだけに情報を置かない。
- 宿泊日を展開すると、room type、担当者、調整日時、LT、正確なrank transition、方向、選択中horizonの変更前ペース・変更後ペース・変化量、観測状態、調整意図との対応、次の確認、親行集計への採否を表示する。room typeは標準room scope順、同一room内は新しい変更順とし、親行集計の対象eventを識別できるようにする。
- 調整意図はrank上げ=`個人予約ペースを下げる`、rank下げ=`個人予約ペースを上げる`として、pure modelが選択中horizonの各eventを分類する。readyかつ意図と同じ向きなら`意図と同方向`、反対なら`意図と逆方向`、変化量0なら`変化なし`、観測未readyまたはrank方向未確認なら`判定材料待ち`とする。親行はfilter後の各`stayDate x roomGroup`の最新eventだけから状態別件数を集計し、過去eventは展開後の個別判定に残す。
- 次の確認は、`意図と同方向`=`様子見・追加調整の緊急度低`、`意図と逆方向`=`直前と同じ上げ / 下げ方向の追加調整余地を確認`、`変化なし`=`同方向の反応と追加調整余地を確認`、`判定材料待ち`=`観測状態またはrank方向を確認`とする。これはexact pointで観測した前後ペースと調整意図の向きの比較であり、調整が因果的に効いた、正解・失敗だった、同方向へ必ず再調整すべきだとは断定しない。具体的な推奨rank / 金額、自動反映、一括反映は追加せず、必要な深掘りは既存Analyze導線へ渡す。
- filterは担当者、宿泊月、曜日、room type、rank方向、観測状態、調整日を持つ。担当者・宿泊月・曜日・room type・方向・調整日はevent集合へ先に適用し、その後に各roomの最新1件を親行へ集計する。観測状態filterは計算後の行へ適用する。担当者filter候補には一意な`stayDate x roomGroup`件数を併記する。filter結果件数と親行・履歴eventそれぞれの比較可能coverageを表示し、該当なしとデータ不足を同じempty stateへまとめない。
- `比較期間: 3日 / 7日`の明示選択を設け、first sliceの初期値は7日とする。親行、展開行、bar、数値、変化量sortは選択中horizonだけを使い、未ready時に別horizonを代用しない。Pilotのcoverageを根拠に初期値を変える場合は、codeだけで変えずspec / decisionと同じ変更集合で更新する。
- sortは`比較可能優先 + 選択中horizonの変化量の絶対値が大きい順`を既定とし、未ready行はready行の後へ置く。同値は宿泊日昇順で安定化する。利用者は宿泊日、最終調整日、担当者、選択中horizonの変化量、対象room数へ切り替えられる。表示語は`効果が高い順`ではなく`ペース変化が大きい順`とする。sort変更は表示順だけを変え、親行の最新event選択と計算値を変えない。
- desktopは階層table、390pxは親行summaryと展開detailを縦に読めるlayoutにする。button、filter、sort、展開状態はkeyboard操作とfocus表示を持ち、accessible tableまたは同等のtext alternativeで色やbarなしでも値と状態を読めるようにする。Next root由来の横overflow、duplicate root、標準calendar押し下げによる操作不能を発生させない。
- shellと保存済みsummaryまたは不足理由は既存Topの3,000ms explanation / decision-ready境界内で返す。可視range全eventを1つの同期処理で再計算せず、bounded batchでmain threadへ制御を返し、同じDOM mutationやsource通知で全行を繰り返し再構築しない。Long Task、calendar cue、Analyze foreground、request / stop、Revenue Assistant write 0を実装時のfixtureとlive gateで確認する。
- rendererは既存TypeScript / DOM / CSSをownerとし、新しいchart dependencyを追加しない。Topにroot 1件、初期最大10親行とし、追加行と履歴は明示展開する。filter / sort / horizon / 展開状態はpage memoryだけに置き、URL、IndexedDB、localStorageへ保存しない。390pxでは親行summaryとdetailを縦積みにし、barがなくても符号付き数値と状態textで同じ内容を読めるようにする。

#### 標準の料金ランク一括反映calendarの補助表示 (`RAU-RR-69`)

- 目的は、Topの標準dialog `料金ランク一括反映`で部屋グループを選んだとき、日付ごとのrankとOH室数に加えて「前回調整から何日か」「その後に何室伸びたか」「同じ曜日は同じLT区間で平均何室伸びるか」を、dialogを離れずに比較できるようにすることである。表示だけを追加し、rankの選択、日付の選択、`最初からやり直す`、`続けて反映する`、`一括反映する`、送信内容、確認promptには関与しない。推奨rank / 金額、自動反映、RAUからの一括反映は追加しない。
- 対象は、as-of当日以降の宿泊日だけとする。`すべて`を選択中は後述の全部屋表示、部屋グループを1つ選択中は以下の部屋別表示とする。過去日、空セル、標準要素を一意に解決できない状態、facility contextが未確定の状態でも表示しない。
- 前回調整は、既存Top calendarが可視範囲へ最大1 GETするrank statusのvalidated eventから、`stayDate x roomGroup`の最新1件を使う。経過日数はas-of日付と反映日（JST）の差とし、当日は`今日`とする。eventがない日は`−`とし、`調整なし`とは断定しない。Topの可視範囲外の月、取得中、取得失敗も`−`とし、理由を詳細へ示す。dialogで反映した直後の調整は、既存のrank status取得が次に行われるまで反映しない。この表示のためのGETは追加しない。
- 伸びは`rooms(as-of) - rooms(反映日)`で、個人予約（`transient`）を主指標、団体込み（`all`）を詳細の補助値とする。同曜日平均は、宿泊日を`D`として`D - 7k日`（`k = 1..12`）の同じ部屋グループについて、同じLT区間の`rooms(as-of - 7k日) - rooms(反映日 - 7k日)`を平均する。各点は保存済みsourceのexactな日付だけを使い、欠損補間、別room / hotel代用、負値の0丸めを行わない。有効sampleが4件未満なら平均を出さない。反映当日は伸びの区間がないため、伸びと平均を出さない。
- toneは、丸め前の`伸び - 平均`が+1室以上なら平均より強い（blue系）、-1室以下なら平均より弱い（orange系）、それ以外または片方が欠ける場合は中立（gray系）とする。符号付き数値を必ず併記し、色だけで意味を伝えない。調整の効果、成功 / 失敗、因果を主張しない。
- cellには`n日前`と`伸び/平均`（整数表示）だけを置き、反映日、rank遷移、個人と団体込みの値、平均の小数1桁、sample件数はcellの詳細Tooltipとaccessible labelへ置く。Tooltipは標準`title`を使わず、hover / focusで遅延なく開くcardとし、宿泊日と経過日数、rank遷移、調整後の伸びと同曜日平均の同一尺度bar、`平均より n室多い / 少ない / 平均並み`、団体込み、平均の算出条件の順に置く。隣の日付を隠さないようcalendarの右外、左外、cellの上下の順で画面内へ配置し、対象cellを枠で示す。Tooltipはpointer操作を受けず、scroll、Escape、対象外への移動、dialog終了で閉じる。凡例の説明も同じTooltipを使う。標準の日付、ホテル全体の販売室数、`部屋グループの販売室数 / 定員`、rank、背景色の値は変更しない。表示中だけcalendarの行高を76pxから81pxへ広げ、rank表示を数px上へ寄せ、下余白を詰めて5週の月が追加scrollなしで収まるようにする。6週の月はcalendar内を縦scrollにして、続きがあると分かる細いscrollbarを表示し、scrollbarで幅が狭まっても日付と曜日がずれないよう必ず7列を保ち、標準の`すべて`がscrollを持たない場合も、cellをdialog下部の操作buttonへはみ出させない。対象外へ戻った時とdialogを閉じた時は元のgeometryへ戻す。
- 全部屋表示（`すべて`）では、標準calendarが空白にする領域へ、先頭の部屋グループのcurrent rankとその標準palette色、先頭と異なるrankの部屋がある印`!`、全部屋で最も新しい調整からの日数、ホテル全体の個人予約の直近7日 / 30日の伸びを表示する。先頭は標準dialogの部屋グループ順とする。伸びはas-of日からの固定期間で計算し、同曜日平均は部屋別表示と同じ`D - 7k日`・同じLT区間・最低4件とする。cellの密度を保つため平均の数値はcellへ置かず、平均との差をtoneで示し、数値はTooltipへ置く。Tooltipには部屋グループ別のrankと前回調整からの日数、7日 / 30日の伸び・平均・差、団体込みの伸びを置く。標準側が選択中rankをcellへ描画した場合は、そのcellのRAU rankと背景色を隠して標準表示を優先する。
- current rankは、Top context確定時に既に読んでいる可視範囲の`current_settings` responseからrank名だけをpage memoryで再利用し、追加GET、storage保存、rank方向の推測を行わない。可視範囲外の月はrankと調整日を出さず、保存済みsourceがある伸びだけを表示する。`一括反映する`が押された後は、page contextが読み直されるまで古い可能性のあるrank、`!`、調整日を隠し、再読み込みの案内をTooltipへ出す。この検知はclickの観測だけとし、標準操作を妨げない。
- 保存済みbooking curve sourceは選択中の部屋グループまたはホテル全体と表示月に必要なkeyだけを32件ずつ読み、同じ対象のsourceが新しく保存された場合だけ再計算する。新規storage、保存形式変更、background取得、Revenue Assistant writeは追加しない。rollbackはentryからruntime起動を外すだけとする。

#### Next Decision Workspace Design Evidence (Unpublished, 2026-07-20)

以下は Next の未公開設計証拠であり、Classic の現公開 layout 契約ではない。既存カレンダーを空間的な基準として残し、`今日の判断` rail と選択中候補の詳細を組み合わせる案を記録する。表示中の 3 か月それぞれに読み取り可能な幅を残せない標準 desktop では、カレンダーを全幅のまま先に置き、rail と詳細をその後ろへ縦に積む。カレンダー 1 か月あたり 560px、rail 最大 356px、workspace gap 14px を同時に確保できる十分な横幅だけで横 2 列を許容する。Revenue Assistant の期間切替、表示切替、標準操作領域を押し下げたり、標準要素へ global style を当てたりしない。

Next の現在の主仮説は `基準日レンズ` とする。カレンダー全体を常時 cluster 色分けせず、利用者が 1 日を基準日に選んだ後だけ類似日を浮かせる。合成 fixture では最大 6 日までとし、基準日変更時は比較対象を reset する。類似度は OH、個人 pace、団体 pace、競合価格を別 dimension として計算・説明し、画面でも `OH`、`個人`、`団体`、`競合` を統合ラベルへ潰さない。欠損 dimension は明示し、個人とほか 2 dimension 以上が揃わない日を強い類似候補にしない。同曜日は説明 tag に使えるが、初期 scoring の隠れた加点にはしない。類似日を選択しても rank 変更、一括調整、write API を自動実行しない。重み、閾値、最大件数、部分比較の操作は合成 fixture の検証値であり、実データ分布と業務判断で評価するまで production contract にしない。

合成 model では個人 pace の一致度0.6以上を必須とし、比較できる根拠を4軸中3軸以上に限定する。総合一致度と根拠充足度は分けて表示し、全4軸が揃わない候補を最上位 tier にしない。booking pace の観測点は配列 index ではなく `leadDays` で整列する。複数日の mini curve は全 card で同じ縦尺度を使い、0を視認用の正値へ持ち上げない。これらの数値自体は production threshold ではなく、誤読を防ぐ fixture contract である。

Next単独運用では、基準日レンズのbooking curve coverageをClassic cacheの偶然の残存へ依存させない。`RAU-UX-151`のNext専用bootstrap / daily deltaが、表示中stay dateのホテル全体と全room group current sourceを段階補充する。選択中基準日のcurrent exactを先に揃え、ほかの日も保存済みの過去pointは期限切れにせず、前回source as-ofより後の不足tailだけを補う。取得中または本日tailのcoverage不足の間は`類似日なし`と断定せず、`比較準備中`と比較可能日数を表示する。候補表示はcurrent tailまで比較可能な日だけから作り、missing / tail未補充 / facility・room group不一致を0としてscoreへ入れない。background sourceが増えた場合は選択を維持したまま比較を再計算し、最大件数やscoring thresholdを取得進捗に応じて緩めない。

`0日前`と`ACT`は類似日レンズでも同一視しない。宿泊日後に初めて取得した着地を過去の`0日前`へ戻さず、分離保存開始前で真の`0日前`を確認できないsourceは`0日前`欠損のまま扱う。直近型referenceの`ACT`は宿泊日後のlanding証拠だけを使い、同じrooms値を`0日前`と`ACT`の両方へ推測配置しない。`0日前`欠損を`1日前`とACTから表示補間することもしない。

初回bootstrapは表示中日付のcurrent sourceとホテル全体の直近型referenceを対象にする。room group referenceはAnalyzeでそのscopeを選んだときだけ不足分を補う。独立した±7 / ±14日同曜日補助線、季節型reference用source、週 / 月 / 隣接日prefetchは基準日レンズのbootstrapへ含めない。取得中も標準calendar、通常日付click、Analyze導線、標準booking curveを隠したり置き換えたりしない。

以下の rail / detail 契約は、基準日レンズと比較する prior design evidence として残す。Next の最終 layout として固定せず、同じ情報や操作を基準日レンズ上でより少ない画面遷移で扱える場合は置き換えてよい。

カレンダー契約:

- 標準画面由来の黒い数値と、既存の青い `団n` 表示は維持する。黒い数値は OH と同じ意味だと確認できていないため、`OH` へ relabel しない。
- 料金調整候補の有無や選択状態を日付セルへ補助表示してよいが、黒い数値、青い `団n`、warm cache marker、保存済み raw source signal、最終変更表示の意味を上書きしない。
- 標準の日付 link は Revenue Assistant が absolute positioning とセル寸法を管理する。RAU の cue はその既存 positioning context を使う子要素とし、日付 link 自体の `position`、3 か月の幅、行位置、cell identity を変更しない。
- カレンダーは日付と曜日の位置関係を把握する基準であり、作業順は rail が担う。
- calendar cue の source は、user decision / resolved、対象月、直近変更 cooldown、work-state、表示上限を適用し、表示上限外の選択中 task を pin した後の最終 `visibleCandidates` とする。対象月の全 active candidate や priority threshold だけから cue を作らない。これにより、cue は常に `今日の判断` rail に現在表示中の task 日付と一致する。
- 初期表示では優先度順 top 10 の日付だけを cue にし、`さらに表示` で rail を 10 件増やした場合は追加された task 日付へ cue を増やす。`10件に戻す` では初期密度へ戻す。表示上限外の候補数と `さらに表示` は維持し、高優先候補を candidate pool から削除しない。11件以上が同じ優先度の場合も、calendar だけへ別 threshold を設けず、rail と同じ順序・表示範囲を正とする。
- cue の短い凡例は `カレンダー左線：今日の判断に表示中の候補日` とする。cue 自体は `aria-hidden` のままにし、日付 link の外に置く説明 node で `今日の判断に表示中 n件` と work-state 内訳を読み上げる。既存 `aria-describedby` token は保持し、RAU が追加した token だけを cleanup する。

`今日の判断` rail 契約:

- 初回同期では、current settings、rank ladder、booking curve evidence の完了を待って空白にせず、最初の await 前に loading shell を 1 件だけ描画する。loading shell はカレンダーを覆わず、`判断データを準備しています。カレンダーはそのまま操作できます。` を live region で伝え、候補 task、work-state control、target month control、write CTA をまだ表示しない。同じ facility / batch / calendar range の有効な list がある再同期では、その list を loading shell へ戻さない。異なる context の list、error、別 context の loading、または host 配置が古い workspace は保持せず、現在 context の loading shell へ自己修復する。
- cold start は `loading shell`、`current settings 完了`、`最初の正しい task`、`選択詳細の evidence 完了`、`表示範囲の candidate evidence 解決` を別 stage として扱う。`最初の正しい task` は、booking curve の直接取得値を含む scoring、priority、confidence、reasonFingerprint、user decision / resolved / 対象月 / work-state filter が確定した候補だけを指し、current settings だけから作った仮方向や仮 rank は表示しない。
- cold start の candidate discovery は、表示範囲全日を 1 回の barrier にしない。current settings から対象月優先・宿泊日順の coverage day を作り、初回は未確認 1 日、後続は最大 7 日ずつ確認して、確定済み候補と evidence を同じ context 内で蓄積する。確認済み日が増えても選択中候補を先頭候補へ戻さず、全日確認前は `候補なし` と断定しない。rail と対象月 option には `確認済み日数 / 対象日数` と部分件数であることを明示する。
- 各 coverage day の必須依存は、その日の roomGroup `currentRaw` と、`asOfDate` 以降に実在する `-14 / -7 / +7 / +14日` の `sameWeekdayRaw` だけとする。current raw が warm cache の終端欠損ならその日は `unavailable`、same-weekday raw だけが終端欠損なら日付確認は進めるが evidence 不足として `要確認` を維持する。pending task がある日は候補確定へ進めず、取得または終端確定後の既存 forced sync で再評価する。
- coverage の browser-local bulk read が失敗した場合は空データや終端欠損へ読み替えず、その batch 全日を transient pending のまま commit しない。同じ context / batch では browser-local read を 1 回だけ自動再試行し、再失敗後も `候補なし` や `unavailable` と断定しない。外部 API request は追加しない。次回の画面操作、warm-cache 完了同期、再入場でも再評価できる。
- coverage day の commit は stayDate だけでなく、その日の roomGroup と exact dependency の fingerprint を保持する。同じ facility / batch / range の current settings で roomGroup が増減した場合は、その日だけ既存 evidence と commit を無効化して再確認する。
- warm cache の対象範囲、task key 集合、request 数、pace、concurrency、retry、run limit は変えず、exact dependency と対象月・日付順で既存 queue を並べ替える。exact-priority task の retry も非優先 task の後ろへ送らない。queue build 完了時は facility / batch に加えて run ID と対象月を照合し、旧月の非同期結果で新しい queue を上書きしない。queue build 自体の失敗は `settled` とみなさず、同じ context では 1 回だけ build を自動再試行し、再失敗後も未確認日の commit を進めない。pre-scan cache hit、取得成功、skip、終端 error のいずれでも対象日の依存が settled した時点で再同期できる。以前 `unavailable` または evidence 不足として commit した日でも、その exact raw が後から保存された場合は該当日だけ commit と evidence を無効化して再評価する。別 worker の終端 error 後に同じ facility / batch の stale in-flight worker が exact raw を保存した場合も、旧 run の統計は更新せず該当日の再評価だけを起動する。performance の初回 timestamp は同じ facility / batch の forced sync でリセットせず、workspace cleanup 後の同日再入場では新しい cold start としてリセットする。
- 非同期完了時の stale 判定は interaction generation、facility、batch、表示 range、calendar host、cell identity を照合する。calendar 内の無関係な class / style / child mutation だけで処理を捨てる粗い DOM generation gate は使わない。構造または利用者選択が実際に変わった場合だけ旧結果を捨てる。
- candidate evidence と filter が確定した後は、選択詳細の重い reference / graph hydration を待たずに task を先に描画する。この段階では task 選択、対象月切替、`Analyzeで詳しく見る` だけを利用できるようにし、work-state、表示件数、rank 順編集、`変更内容を確認`、`様子見`、`対応不要` は選択候補の detail evidence が完了するまで無効または非表示にする。対象月切替時は旧月の rail / detail / calendar cue を即時に消し、同一 context の対象月 select を残した loading へ移る。対象月 option は facility / batch / calendar range が一致する context だけで再利用し、旧 context の select event から別施設や別範囲の月を warm-cache priority へ渡さない。evidence が欠損した場合は `needs_evidence` stage とし、work-state filter / count / calendar cue と active view を候補の新しい state へ再計算して選択を維持する。選択候補が新しい state の表示上限外でも上限内へ pin し、別候補へ自動 fallback しない。同一 context の terminal readiness は再同期へ引き継ぎ、work-state navigation は full calendar sync を起こさず現在 run 内で切り替える。同一 context で一度表示した work-state navigation は、別 state の先頭候補または再取得中の選択候補が pending でも unmount せず、pressed 状態と focus を維持する。これにより次候補の preview を自動 hydrate せず、work-state navigation だけを再び利用可能にする。候補の判断操作は `未取得` / `要確認` のまま無効を維持し、完了したように扱わない。
- 選択詳細の booking curve preview は選択中候補だけを lazy hydrate し、全表示候補の preview 完了を rail 初描画の前提にしない。別 task を選択した場合はその候補だけを同じ契約で hydrate する。raw source、stored status、reference cache の browser-local read error は confirmed missing と分けて transient とし、terminal cache に保存しない。transient な complete / missing だけに `判断根拠を再取得` を表示し、押下時は選択中 1 候補の browser-local read だけを明示的に再試行する。permanent missing に再取得を表示せず、自動 retry、warm-cache request、未選択候補の hydrate、外部 API request を追加しない。これによって API request scope、request pace、concurrency、保存 schema は変更せず、保存済み evidence の読み取りと描画の依存順だけを分離する。
- 段階描画中も OH / キャパは current settings、個人 / 団体は booking curve の直接取得値を使う。個人 / 団体の preview hydrate 完了前でも scoring evidence に直接値があればその値を表示し、0 は `0`、欠損は `未取得` とする。差し引き補完は行わない。
- rail header の progress 文言は安定した 1 つの `aria-live="polite"` status で通知し、detail evidence の状態文は追加の live region にしない。stage ごとに focus を移動せず、候補 key または対象月 select が残る再描画では選択と focus を維持する。transient retry の押下時だけ、消える retry button から同じ evidence host へ focus を移して pending / 完了後も操作位置を失わない。
- partial coverage の件数は、filter 前に見つかった候補総数と rail の実表示件数を分け、`候補N件が見つかっています（現在M件表示）` と伝える。対象月 option の `確認済み` は全体状態を一律に付けず、各月の coverage から個別に判定する。0件でも全日確認前は `確認を続けています` とし、終端の `候補はありません` と区別する。
- `data-ra-fetch-performance-summary` には、rank recommendation run の開始、shell、current settings、candidate evidence、first task、selected evidence の timestamp と、日付・roomGroup・candidate・対象月・evidence 状態の件数だけを sanitized 値として追加できる。facility ID、stay date、roomGroup ID / 名、価格、在庫値、request / response body、raw trace、Cookie、token、credential は含めない。
- 候補単位は `stayDate x roomGroup` とし、選択 key は少なくとも stayDate と roomGroup を含む安定 key にする。
- 対象月 filter と表示件数 control は維持する。候補は宿泊日で grouping し、各 task に部屋タイプ、判断方向、現在 rank、候補 rank、根拠取得状態を表示する。
- 対象月を変更した場合は、rail の task、選択詳細、calendar cue を同じ対象月へ同期する。calendar cue だけが新しい月へ移り、rail または詳細に旧月の候補が残る状態を許容しない。
- 作業状態は `判断可能`、`要確認`、`保留・直近` の 3 つとし、各件数を表示する。pending decision、rank 変更処理中、直近変更がある候補は `保留・直近` を優先する。変更候補または根拠が揃わない、注意が残る、送信不可、監視、対象外の候補は `要確認` とする。それ以外の active な上げ / 下げ候補を `判断可能` とする。
- 選択中 task は視覚表示と `aria-selected` で区別する。filter または再同期で選択中 task が消えた場合は、利用可能な state と候補へ安全に fallback し、別 task の詳細を同じ選択として扱わない。
- HTTP 401 は再ログイン、HTTP 403 は権限確認、その他 HTTP status と network error は取得失敗として区別し、候補が空である状態と混同しない。

選択詳細契約:

- 見出しに宿泊日と roomGroup、判断方向を表示し、現在 rank と候補 rank を対で表示する。
- 在庫指標は `OH n / キャパ m`、需要内訳は `個人 n` と `団体 n` を別項目で表示する。OH / キャパは current settings、個人 / 団体はそれぞれの直接取得値を使う。別項目との差し引きでは作らない。
- OH、キャパ、個人、団体を取得できない場合は、その項目を `未取得` とする。0 は有効値として `0` と表示する。
- 選択中の 1 候補だけについて、booking curve の全体 / 個人 / 団体、reference、主要根拠、注意、前回変更、更新状態を表示または hydrate する。全候補分の重い evidence を同時に描画しない。
- 深い確認が必要な場合は `Analyzeで確認` を使う。`様子見` と `対応不要` は browser-local decision として維持する。
- rank 変更の初期操作は `変更内容を確認` とし、task card、カレンダー、初期詳細に最終送信 button を置かない。最終確認 region 内だけに `この内容で変更する` と `確認をやめる` を置き、前者の明示押下だけが送信前 guard を開始できる。確認を開いたまま待っても送信しない。
- warm cache の月別優先取得と状態表示は、workspace の主判断導線を分断しないよう選択詳細の後へ置く。取得中、完了、skip、失敗、停止、retry 待ち、ログイン確認、権限確認を画面内の文脈で確認できるようにする。

first wave の workspace では、推奨レート金額、forecast 数値、sales / ADR 数値、競合価格の金額、差額、percent を task card や判断 summary の主表示へ追加しない。これらを表示候補に戻す場合は、入力データ、比較対象、判断条件、誤読を避ける表示単位を別 task で先に決める。

#### Classic Published Top List Contract (Frozen)

以下は Classic の現公開契約である。Next への cutover が明示承認され、parity gate と配布分離を通過するまでは、カレンダー下 9 列 list / row preview を有効な Classic layout として扱う。Next の calendar decision workspace と衝突する場合も、Classic を暗黙に上書きしない。candidate scoring、data source、lifecycle、API adapter、安全 guard は Classic の既存契約を維持する。

#### Retired Classic Candidate-list Contract

以下の料金調整候補list、row preview、操作cellはClassicの履歴契約であり、Nextへ実装するactive contractではない。Nextでは表形式の候補一覧を廃止し、前述の基準日レンズとAnalyze導線を正とする。旧節から再利用する場合は、一覧構造ではなく、個別の根拠・安全guard・表示意味を現在のspecへ明示的に採用し直す。

Classicのトップ画面には、料金調整候補リストを追加する。

- 日付 x 部屋タイプ単位の候補を優先度順に表示する。
- 料金調整候補リストは、トップ画面のカレンダーより下に配置する。カレンダーの表示範囲を見たあとに、同じ表示範囲内の作業キューとして候補を読むためである。カレンダー上部の期間切替、表示切替、標準操作領域を押し下げる位置には置かない。
- 最大件数は初期値を持つ。初期候補は top 10 とする。利用者が top 10 の外の active candidates を確認したい場合は、`さらに表示` で表示上限を 10 件ずつ増やせる。表示上限の最大値は 50 件とする。表示上限が初期値を超えている場合は、`10件に戻す` で初期表示へ戻せる。
- 表示対象は、user decision と rank change resolved による lifecycle filter を適用した後の active candidates から選ぶ。candidate pool を作る段階で先に top 10 へ切ると、上位候補が `様子見`、`対応不要`、または `反映済み` で非表示になった場合に、11 件目以降の有効候補で作業キューを埋め戻せないためである。
- 表示対象は、対象月でさらに絞り込める。top 画面で `候補データ優先取得` の先 6 か月カードが表示できる場合、対象月 filter の選択肢も同じ基準月から 6 か月分を表示する。各月の件数は lifecycle filter と rank change resolved filter を適用した後の active candidates から数え、候補が 0 件の月も選択肢として残す。先 6 か月カードが解決できない場合は、従来どおり active candidates に含まれる月だけを表示する。初期値は `全ての月` とする。対象月を変更した場合は表示上限を初期値 10 件へ戻し、開いている booking curve preview、競合価格 preview、rank change preview を閉じる。対象月 filter は表示専用の条件であり、candidate scoring、priority、confidence、reasonFingerprint、rank order、manual override、user decision、resolved 判定、Revenue Assistant write API endpoint、rank change payload は変更しない。対象月変更時に同じ `YYYYMM` の booking curve warm cache priority を要求してよいが、request 間隔、同時実行数、取得対象期間、保存 schema は既存 queue 契約を維持する。
- 表示対象は、表示モードでさらに絞り込める。初期値は `全て` とする。表示モードは `全て`、`上げ検討`、`下げ注意`、`注意あり` とする。`上げ検討` は `action="raise_watch"` の候補だけ、`下げ注意` は `action="lower_watch"` の候補だけ、`注意あり` は不足または注意 diagnostics が残る候補だけを表示する。表示モードは表示専用の条件であり、candidate scoring、priority、confidence、reasonFingerprint、rank order、manual override、user decision、resolved 判定は変更しない。
- top 10 の外にも候補がある場合は、件数を表示し、表示上限が最大値に達していない場合だけ `さらに表示` を表示する。表示上限が初期値を超えている場合は、top list meta の下に `10件に戻す` を表示する。
- リスト上部の summary は常時表示を短くする。常時表示は、表示中候補件数、基準日、保存済み raw source 状態、不足または注意の有無、対象月 filter または表示モードが有効な場合の条件外件数、非表示件数、表示上限外件数に絞る。推奨方向別件数、優先度別件数、確度別件数、不足または注意の種類別件数は title または折りたたみ内で確認できる状態を維持する。基準日は表示中候補の `asOfDate` であり、`宿泊まで` の日数計算に使う日付を利用者が確認するための表示である。表示中候補の `asOfDate` が 1 種類で、ブラウザの当日より前である場合は、`基準日 5/28・前日`、`基準日 5/27・2日前` のように、当日から見た鮮度を追加表示する。表示中候補の `asOfDate` が複数混在し、かつ最古の `asOfDate` がブラウザの当日より前である場合は、`基準日 複数・最古 5/28・前日` のように、最も古い基準日と鮮度を追加表示する。これは top list に出ている候補の内訳であり、全候補母数、推奨レート金額、forecast 数値、sales / ADR 数値、競合価格の金額または percent を示すものではない。
- リスト上部の summary には、保存済み `booking_curve_raw_source:v2` の状態を非数値で表示する。分類は `最新基準日あり`、`過去基準日あり`、`未保存`、`取得中`、`取得失敗` とする。`最新基準日あり` は候補と同じ `asOfDate` の raw source がある状態、`過去基準日あり` は同じ stay_date と roomGroup の raw source はあるが候補と同じ `asOfDate` ではない状態、`未保存` は保存済み raw source がない状態、`取得中` は warm cache の現在 task または queue に同じ `stayDate x roomGroup` の `currentRaw` task が残っている状態、`取得失敗` は同じ `stayDate x roomGroup` の優先 task が retry 上限後に error 扱いになった状態を指す。この表示は根拠データの読み取り状態を示すためのものであり、candidate scoring、priority、confidence、reasonFingerprint、rank order は変更しない。
- 表示中候補と一致する `currentRaw x roomGroup` task を warm cache が処理中の場合、summary、`候補データ優先取得` strip、または料金調整候補 list 直後の画面内 status に `候補データ更新中` を表示する。右下固定 indicator は使わない。取得または skip 後は既存どおり `rank-recommendation-warm-cache` reason で calendar sync を再実行し、保存済み raw source を使って候補を再評価できるようにする。この処理は既存 warm cache queue の並び替えであり、API request 範囲、request 件数、request 間隔、同時取得数は変更しない。
- 月別優先取得ボタンを押した場合、top list の `対象月` filter は押した `YYYYMM` へ切り替える。表示上限は初期値 10 件へ戻し、開いている booking curve preview、競合価格 preview、rank change preview は閉じる。rank change pending がある場合は、未確定操作の `取消` と満了後の guard が見えなくならないよう、pending 行を維持するか filter 切替を遅延する。月別優先取得による filter 切替は表示専用の補助であり、candidate scoring、priority、confidence、reasonFingerprint、rank order、user decision、resolved 判定、Revenue Assistant write API endpoint、rank change payload、pending 秒数は変更しない。
- 月別優先取得の完了後に再同期した場合、top list summary は対象月の再評価結果を一時表示してよい。比較対象は、取得開始直前と取得後再同期後の `対象月` filter 適用済み active candidate 件数、表示中候補件数、保存済み raw source 状態別件数、状態 badge の `取得中`、`確認不足`、`根拠あり` 件数である。summary の本文は、候補件数と不足解消の差分を短く伝える表示に限定する。例は `対象月 2026-08: 候補 +3件、確認不足 -5件` とする。この summary は画面内 memory の一時表示であり、IndexedDB、localStorage、docs、Git 管理へ保存しない。request body、response body、raw trace、Cookie、token、credential、価格や在庫の非公開データは保存しない。
- 不足または注意の種類別件数は、表示中候補の diagnostics から作る `booking_curve または reference 不足`、`forecast 比較不足`、`sales / ADR 比較不足`、`同曜日比較不足`、`競合価格の部屋タイプ対応未確認`、`団体主因のため上げ判断を抑制`、`部屋数条件により判定制限`、`隣接ランク表示に制約あり` の非数値要約である。これは候補行を読む前に、判断材料の不足がどこに偏っているかを知るための表示であり、candidate scoring、reasonFingerprint、rank order、API request 範囲、推奨金額は変更しない。
- lifecycle filter、対象月 filter、表示モード適用後に表示上限を超える active candidates がある場合は、summary に `他 n件` を表示する。これは現在の表示上限の外にも確認候補が残っていることを示すための件数である。`さらに表示` と `10件に戻す` は表示件数だけを変更する入口であり、candidate scoring、sort、対象月と表示モード以外の filter 条件、rank order、manual override、user decision、resolved 判定、API request 範囲、request 件数、推奨金額表示は変更しない。
- user decision または rank change resolved により active list から外れた候補がある場合は、summary に非表示件数を表示する。分類は、利用者判断による非表示と、rank 変更反映済みによる非表示に分ける。これは候補 list が短い、または空に見える理由を説明するための表示であり、candidate lifecycle、scoring、rank order、API request 範囲、推奨金額は変更しない。
- `current settings` が取得できない場合は、候補行を空にし、リスト上部の status に失敗理由を表示する。HTTP 401 の場合は Revenue Assistant への再ログインが必要であること、HTTP 403 の場合は閲覧権限確認が必要であることを表示する。その他の HTTP status は `current settings` 取得失敗として HTTP status を表示する。これは候補生成に使う入力が欠損した状態を利用者に示すための表示であり、rank order、scoring、candidate lifecycle、API request 範囲は変更しない。

行項目:

- 優先度。
- 確度。`confidence` の内部値をそのまま数値表示せず、`高`、`中`、`低` の段階表示に丸める。不足または注意が残る候補では、cell 本体に `高・注意あり`、`中・注意あり`、`低・注意あり` のように短い補助表示を付ける。hover tooltip では、確度が予測精度、推奨金額の正確さ、または Revenue Assistant への反映可否を保証する値ではないことを示し、主要根拠と不足または注意の種類だけを非数値で表示する。
- 宿泊日。
- 宿泊まで。`stayDate - asOfDate` を日数で表示する。当日は `当日`、日数を計算できない場合または宿泊日が `asOfDate` より過去の場合は `-` と表示する。これは作業の緊急度を読みやすくするための表示であり、priority、confidence、candidate lifecycle、API request 範囲は変更しない。
- 前回変更。`/api/v3/lincoln/suggest/status` で取得済みの rank change history から、同じ `stayDate x roomGroupId` の最新 rank 変更内容と経過日を表示する。2026-06-02 時点の 9 列 row layout では、前回変更を独立列へ戻さず、`推奨` cell の補助行に `前回 ランク 11→10 経過 2日前` のように項目別で表示する。表示する項目は、取得できる場合は `ランク 変更前→変更後` と `経過 n日前` である。月日や年月日は補助行へ表示しない。履歴がない場合は cell 本体に補助行を出さず、title 側で履歴なしを確認できる状態にする。hover tooltip または title では、経過日、変更内容、実行者が取れる場合の実行者、候補が表示されている理由を表示する。候補表示理由は、前回変更が基準日より前であること、基準日以降の変更で通常は resolved 非表示になること、利用者判断がないこと、様子見 cooldown が切れていること、前回判断とは別の `reasonFingerprint` であること、または前回判断後に `confidence` 表示段階が上がったことを区別する。この表示は表示補助であり、cooldown 期間、resolved 判定、candidate scoring、priority、confidence、API request 範囲は変更しない。
- 部屋タイプ。
- 現ランク。`RAU-RR-52` では、この cell に hover / focus tooltip を追加し、同じ宿泊日の全部屋タイプの現ランクを一覧表示する。tooltip の列は `部屋タイプ`、`現ランク`、`対象候補との差`、`備考` とする。`対象候補との差` は rank order source が確認できる場合だけ表示し、rank order が `unresolved` の場合、対象候補または比較対象の current rank が rank ladder 上で解決できない場合は `順序未確認` と表示する。`RAU-RR-57` では、この tooltip に `販売室数` 列を追加する。`販売室数` は、ここでは `/api/v1/suggest/output/current_settings` の `max_num_room - remaining_num_room` で計算する予約済み室数を指す。分母は同じ response の `max_num_room` を指す。この tooltip は UI 表示用であり、価格計算、候補方向、priority、confidence、reasonFingerprint には使わない。
- 推奨方向または推奨ランク方向。recommended rank が存在し、既存の単一行 rank 変更 guard を通せる行では、同じ cell 内に `推奨反映` button を表示してよい。この button は既存 `rank-change-submit` handler を使い、押下直後に Revenue Assistant へ POST せず、5 秒 pending、取消、送信直前 current rank 再取得、rank status 再取得、同一 `stayDate x roomGroup` pending block、反映確認を必ず通す。rank ladder の端で `上限ランク: 上げ余地なし` または `下限ランク: 下げ余地なし` になる候補、recommended rank がない候補、送信不可 diagnostics がある候補では quick submit を出さない。
- rank order の現在 source と、高ランクから低ランクへの順序。
- 利用者が high-to-low の rank 順序を手動保存する入口、現在の入力順を逆順にして保存する入口、保存失敗理由を具体的に表示する status、推定順序へ戻す reset 入口。
- 主要根拠。cell 本体には reason code の非数値要約だけを表示し、hover tooltip では同じ主要根拠と、不足または注意の種類を非数値で表示する。これは利用者が根拠欄を読む流れのまま、booking curve / forecast / sales / ADR / 同曜日 / 競合価格対応 / 団体主因 / 小キャパ / 隣接ランク制約の注意を確認できるようにするためである。
- 状態。この cell は、既存 diagnostics と raw source status から作る短い非数値 badge として表示する。入力は既存 reason code、diagnostics、保存済み `booking_curve_raw_source:v2` の状態、warm cache pending、curve preview diagnostics、rank change disabled reasons である。比較対象は、根拠が揃っているか、取得中か、不足または注意があるか、対象外か、rank 変更を送信できない理由があるかである。出力は `根拠あり`、`取得中`、`確認不足`、`送信不可`、`対象外` のような短い label と title 補足に限定する。`確認不足` と `送信不可` が同時に成立する場合は、行から rank 変更を送信できないことを先に伝えるため、badge 本文は `送信不可` を優先する。`確認不足` の内容は title の `注意` 行に残す。金額、差額、percent、forecast 数値、sales / ADR 数値、競合価格の金額は表示しない。
- `Analyzeで確認`。
- `曲線`。押下すると、同じ `stayDate x roomGroup` の booking curve preview を候補 row 直下に開く。もう一度押すと閉じる。preview 内または開いた button 上で `Escape` を押した場合も閉じる。閉じた後の focus は、preview を開いた `曲線` button へ戻す。preview は Analyze 画面へ遷移せずに見るための表示補助であり、candidate scoring、priority、confidence、reasonFingerprint、rank order、user decision、resolved 判定、API request 範囲、Revenue Assistant write / bulk apply は変更しない。
- booking curve 要点 popover。`RAU-RR-54` では、既存の `曲線` preview block を残したまま、候補行内に hover / focus / click で開ける小型 popover を追加する。popover は保存済み `booking_curve_raw_source:v2` と既存 preview 用 data を使い、新規 API request 範囲、request 件数、request 間隔を増やさない。表示内容は、詳細 chart 全体ではなく、判断に必要な要約、全体 / 個人 / 団体の現在値、reference curve との差分の非数値要約、不足 diagnostics に限定する。forecast 数値、sales / ADR 数値、競合価格金額、推奨レート金額は表示しない。
- `競合価格` preview。料金調整候補 row から競合価格を確認する導線は、常時表示の列を増やさず、`曲線` と同じ row 直下 preview として押下時だけ開く。button は、対象 `stayDate` があり、競合価格 snapshot adapter が使える top row で表示する。開閉、`Escape` close、focus return は `曲線` preview と同じ契約にする。preview の対象日は row の `stayDate` とし、対象 room type は候補の `roomGroupName` と `jalanFacilityRoomType` の対応が確認できる場合だけ強く絞る。対応確度は `confirmed`、`ambiguous`、`unknown` の 3 段階で扱う。`confirmed` は、保存済み snapshot の部屋タイプ label が `roomGroupName` に一意に含まれる場合だけとし、その label で preview graph を絞り込む。`ambiguous` は複数 label が候補になる場合、`unknown` は label が見つからない、または snapshot 側に比較できる label がない場合とする。`ambiguous` / `unknown` では、保存済み snapshot 全体の人数別最安値 graph と状態文を表示し、部屋タイプ対応未確認を金額推奨や候補方向の主因として扱わない。preview の読み順は、state message、部屋タイプ対応 note、graph または empty / error state の順にする。部屋タイプ対応 note は利用者向けには日本語優先で表示し、DOM には `data-ra-rank-recommendation-competitor-preview-room-type-note` marker を付ける。cache hit では保存済み snapshot を表示し、未取得または不足時は押下後に対象日の競合価格 snapshot 取得を開始する。同じ `facility x stayDate` の in-flight request は重複発行しない。取得中、取得失敗、データなし、再取得を preview 内に表示し、金額、差額、percent を top list 本文や summary へ常時表示しない。Revenue Assistant write API、rank 変更 POST、自動反映、一括反映は追加しない。
- 行内 rank 変更。`RAU-RR-55` では、既存の `rank調整` preview block を残したまま、候補行の `推奨` 付近または action cell に、推奨 rank を初期値にした rank select と `反映する` button を追加した。`RAU-UX-78` 以降は、rank select と `反映する` button を常時表示せず、`rank調整` preview が開いている場合、または rank 変更 pending / 結果表示が必要な場合に表示する。`RAU-UX-95` では、recommended rank が存在する行に限り、`推奨` cell 内の `推奨反映` button から同じ送信候補を pending へ渡せるようにする。利用者は preview 内では任意 rank を選べるが、`推奨反映` は candidate の recommended rank だけを送信候補にする。送信対象は観測済み `/api/v1/lincoln/suggest` の単一行 custom rank path に限定する。押下後は既存の 5 秒 pending、`取消`、送信直前 current rank 再取得、rank status 再取得、反映確認を再利用し、行内で `反映する`、`推奨反映`、`取消`、`反映中`、成功または未確認結果を表示する。
- `rank調整` preview。押下すると、同じ `stayDate x roomGroup x reasonFingerprint` の rank 変更 preview を候補 row 直下に開く。もう一度押すと閉じる。preview 内または開いた button 上で `Escape` を押した場合も閉じる。閉じた後の focus は、preview を開いた `rank調整` button へ戻す。この keyboard close は表示状態だけを変え、rank select の選択値、送信前 pending、送信済み結果、Revenue Assistant write API は変更しない。
- 行内 rank 変更の rank select は、rank ladder の全候補から作る。初期値は recommended rank とし、利用者が別 rank を選んだ場合は、その rank code と rank name を送信候補として pending に渡す。select の変更は表示上の送信候補だけを変え、candidate scoring、recommendedRank、reasonFingerprint は変更しない。
- `様子見`。
- `対応不要`。
- 操作 cell では、常時表示する主操作を `Analyzeで確認`、`曲線`、`rank調整` に絞る。booking curve 要点 popover、`様子見`、`対応不要` は secondary actions として折りたたむ。DOM selector、button action、pending cancel、preview row、rank select の selector は維持するが、常時目に入る command 数を減らす。これは UI 表示密度を下げるための変更であり、Revenue Assistant write API endpoint、candidate scoring、priority order、confidence calculation、rank change payload、pending 秒数は変更しない。

後続のトップ画面意思決定支援:

- first wave の後続では、トップ画面の料金調整候補から Analyze 画面へ遷移せずに、該当 roomGroup の booking curve、前回変更日、rank 調整操作、取消可能な反映バッファを確認または操作できるようにする。
- ただし、Revenue Assistant write API、rank 変更の request shape、安全制約、取消可能時間、partial failure、同時更新時の挙動が未確認の間は、トップ画面からの rank 変更を実装済み仕様として扱わない。
- `RAU-RR-48` の read-only 確認により、標準の料金ランク一括反映 UI には送信前の modal state、`最初からやり直す`、`閉じる` 時の確認 prompt、`続けて反映する` state があることを確認した。一方で、送信後の rollback または短時間 undo は未確認である。
- `様子見`、`対応不要`、将来の rank 変更操作は、押下直後に即時確定して戻せない挙動にしない。少なくとも短時間の取消入口を持つ反映バッファを設ける。browser-local の `様子見` と `対応不要` は RAU 内で確定前に取り消せる設計にする。将来の Revenue Assistant rank 変更では、RAU 内の pending state は送信前の取消に限定し、送信後 undo を実装済みとして扱わない。
- `RAU-RR-49` では、`様子見` と `対応不要` を押した直後に IndexedDB へ保存せず、5 秒の in-memory pending state に入れる。pending 中は対象候補 row の `様子見` と `対応不要` button を disabled にし、行内に `n秒後に確定` と `取消` button を表示する。`取消` を押すと timer を破棄し、decision record を保存しない。
- pending timer が満了した場合だけ、従来と同じ `rank-recommendation-decisions` record を保存する。保存後の cooldown、dismiss、confidence escalation、reasonFingerprint による lifecycle filter は既存契約を維持する。
- pending state は browser memory 上だけに置く。画面 reload、別施設または別 batch への切替、script 再実行で pending state が失われた場合は保存しない。これは未確定の利用者判断を、意図せず後から確定させないためである。
- `RAU-RR-56` では、既存の `様子見` と `対応不要` の 5 秒 pending 保存ロジックを維持したまま、表示文言、配置、色、disabled 状態、`取消` の見え方を rank 変更 pending と同じ操作感へ揃える。保存前の `取消` で IndexedDB に何も保存されない挙動、timer 満了後だけ従来の decision record を保存する挙動、cooldown、dismiss、confidence escalation、reasonFingerprint の既存 lifecycle は変更しない。
- 前回変更履歴は top list の `推奨` cell の補助表示と title に表示する。9 列 row layout では `前回変更` を独立列へ戻さない。補助表示は項目別にし、月日や年月日は表示せず、経過日は `n日前` を表示する。rank change history による resolved 判定、user decision cooldown、候補再表示条件を区別できる表示にする。前回変更からの経過日が近い候補に推奨が出る場合は、cooldown が効いていないのか、別 roomGroup、別 reasonFingerprint、confidence 表示段階上昇、または販売状況変化として再表示されているのかを検証できるようにする。
- booking curve preview は、Analyze 画面と同じ意味の全体 / 個人 / 団体、reference curve、不足 diagnostics を使う。top list 上では tooltip ではなく候補 row 直下の追加 row として表示し、候補一覧の作業順を保ったまま開閉できるようにする。preview の data source は既存保存済みの `booking_curve_raw_source:v2` とし、top list preview のために `/api/v4/booking_curve` の request 範囲、request 件数、request 間隔を増やさない。raw source がない場合または基準日以前の booking curve point がない場合は、chart の代わりに不足 diagnostics を表示する。reference curve は、保存済みの derived reference curve がある場合はそれを使い、ない場合は保存済み `booking_curve_raw_source:v2` から Analyze と同じ直近型または季節型の計算関数で再計算する。preview 表示のために不足している reference source を新規 API request で取得しない。直近型 reference curve の保存済み derived record または計算元 raw source がない場合は、季節型と同じ線を代用せず、直近型を欠損として扱う。季節型 reference curve の計算元 raw source がない場合だけ、対象日の raw source に含まれる前年、2年前、3年前の room count から作る historical reference を fallback として使う。top list preview では forecast 数値、sales / ADR 数値、競合価格の金額、推奨レート金額を直接出す契約にはしない。
- `RAU-AF-11` では、Analyze 画面の booking curve と top list preview の `個人 / 団体` 切り替えで、切り替え直後に表示が空にならないようにする。切り替え時は、まず現在保持している最新の `SalesSettingPreparedData` と rank status snapshot から Analyze 側の全体 summary、室タイプ別 card、rank overview、競合価格グラフ位置を再描画し、その後に通常の calendar sync を強制実行する。top list preview は保存済み `booking_curve_raw_source:v2` から作った preview 用 snapshot を保持し、`個人` と `団体` の両方の segment variant を同じ preview data 内に持たせる。切り替え直後は開いている preview row をその snapshot から再描画し、通常 sync 開始時の sales setting cleanup は preview 内の booking curve section を削除しない。preview 用に `/api/v4/booking_curve` request 範囲や request 件数を増やさない。

first wave の top list では forecast 数値を直接表示しない。forecast が評価後に scoring 補助として使われる場合でも、top list では priority、confidence、主要根拠、diagnostics に反映する。`予測最終室数` のような数値を top list に出すと、利用者が current、reference curve、forecast、推奨ランク方向を混同しやすいためである。`confidence` は候補の根拠がどれだけ揃っているかを示す補助情報であり、実価格や予測値の精度を保証する値ではない。そのため top list では、内部値を直接出さず、確度の段階表示に留める。summary と確度 tooltip でも forecast 数値、sales / ADR 数値、競合価格の金額または差額、percent は表示しない。

トップカレンダー badge は optional とする。入れる場合でも、warm cache marker、保存済み raw source signal、団体室数表示、最終変更表示と意味を混同しない。候補リストを作業順の主導線とし、badge は補助表示に留める。

### Analyze

Analyze 画面では、該当日付の候補一覧と部屋タイプ別 signal detail を表示する。

- 該当 stayDate の候補一覧を表示する。
- pending focus がある場合は、Analyze 上部候補一覧を「遷移元候補の確認」と「同日他候補の確認」に分ける。遷移元候補は top 画面から選んだ `stayDate x roomGroup` を示し、利用者が最初に確認する行として表示する。同日他候補は、同じ宿泊日に残る別 roomGroup の比較対象として表示する。pending focus がない場合は、従来どおり該当 stayDate の候補一覧を 1 つの一覧として表示してよい。
- Analyze 上部候補一覧は read-only とする。反映操作、一括反映、自動反映、Revenue Assistant write API は追加しない。分割表示は見出し、説明、並び、highlight だけの変更であり、candidate scoring、priority、confidence、reasonFingerprint、rank change payload、API request 範囲は変更しない。
- 部屋タイプ別 card に signal detail を出す。
- トップのリストから遷移した場合、sessionStorage などで pending focus を保持する。
- トップのリストから遷移した場合、対象 roomGroup card を開く、scroll する、highlight する。
- トップのリストから遷移した場合、highlight した roomGroup card に、どの料金調整候補から来たのかを示す短い summary を表示する。summary は推奨方向、主要根拠、不足または注意の非数値要約に限定し、forecast 数値、sales / ADR 数値、競合価格の金額、差額、比率、推奨レート金額は表示しない。
- rank change が発生したら `resolved_by_rank_change` として active list から外す。ただし履歴は削除しない。

forecast 実装前は、Analyze detail に forecast 数値を表示しない。評価後に表示する場合も、最初は Analyze detail の diagnostics として扱い、top list への簡易表示とは別 task で判断する。表示する場合は、current、reference curve、forecast の入力、処理、出力を区別できる label と missing diagnostics を持たせる。

## React Island And UI Primitive Contract

この section の decision workspace / rail 記述は未公開 Next prior design evidence である。Classic の9列 list契約や、Next の現行基準日レンズを暗黙に置き換えない。再利用する component / state / guard だけを明示的に選ぶ。

React 化の目的は、Revenue Assistant 本体を React application として置き換えることではない。目的は、userscript が追加する UI の入力、UI state、利用者操作、出力 DOM、副作用呼び出しを分け、候補 list の表示と操作を保守しやすくすることである。

React 化する候補:

- decision workspace の `今日の判断` rail、target month、work-state control、task card、選択詳細、最終確認 region。
- workspace 内の read-only 表示部品。例: 現在 / 候補 rank、OH / キャパ、個人 / 団体、主要根拠、booking curve evidence host。
- workspace 内の browser-local UI state。例: 選択中 task、work state、表示件数、target month、最終確認 open state、rank select state。
- workspace 内の pending / result 表示。例: `様子見`、`対応不要`、rank 変更の反映確認中、成功、未確認、失敗。

React 化しない候補:

- Revenue Assistant 本体の routing、標準 UI、標準 table、標準 graph。
- candidate generation、priority / confidence scoring、reasonFingerprint 作成。
- IndexedDB adapter、Revenue Assistant API adapter、write guard、request queue、background queue。
- Tampermonkey metadata、配布版生成、Chrome DevTools Protocol smoke helper。

React component が扱ってよい入力、状態、出力:

- 入力は、`RankRecommendationReactListSnapshot` と、その中の candidate、button、control、evidence placeholder snapshot に限定する。
- `derived from snapshot` は、task card、表示文言、button title、disabled 状態、evidence placeholder key である。work-state 判定、OH / キャパ、個人 / 団体、reason summary を component 内で再計算しない。
- `browser-local UI state` は、React component 内で持ってよい。対象は選択中 candidate key、最終確認 open state、選択中 rank code のように、表示と送信候補だけを変える一時 state に限定する。
- rank change の active / confirming / result state は main module が管理し、React component は snapshot に含まれる状態を表示する。React component は `この内容で変更する` の delegated action を表すだけで、API adapter を直接呼ばない。
- `temporary display state` は、task selection、最終確認 open state、focus state である。Revenue Assistant API request、IndexedDB write、rank change POST は component 内で直接行わない。
- 出力は scoped `data-ra-*` selector、button attribute、link href、aria attribute、evidence placeholder DOM とする。workspace prior design の smoke selector は設計証拠として維持し、Next 基準日レンズの合格条件とは分ける。
- 利用者操作は既存 delegated event handler に届く `data-ra-rank-recommendation-button-action` などの属性で表す。React component から API adapter を直接呼ばない。

UI primitive 導入方針:

- 自前 UI primitive は、button、pending notice、React row actions、preview row、現ランク tooltip、rank select、details 系操作に使い続ける。
- 外部 UI ライブラリは、CSS theme 全面導入や component suite 置き換えではなく、必要な component だけを取り込む。
- 2026-05-31 の完全移行レーンでは、最初の外部 UI ライブラリ component として Radix UI `@radix-ui/react-popover@1.1.15` の Popover だけを採用する。対象は、トップ料金調整候補 list の booking curve 要点 popover である。
- booking curve 要点 popover は、既存 `curvePopoverItems` だけを入力にし、Revenue Assistant API request、IndexedDB write、candidate scoring、reasonFingerprint、rank change adapter を直接扱わない。
- Popover の trigger と content は `data-ra-rank-recommendation-curve-popover`、`data-ra-rank-recommendation-curve-popover-content`、`data-ra-rank-recommendation-ui-primitive` を持ち、既存 selector contract と smoke helper の確認入口を維持する。
- Radix Popover は Portal を使うため、CSS は content 自体の data attribute へ当てる。Revenue Assistant 本体 DOM へ global theme、CSS reset、design token を注入しない。
- write API に近い操作へ primitive を適用する場合は、二段階の明示確認、送信前取消、送信直前 current rank 再取得、rank status 再取得、反映確認、同一 `stayDate x roomGroup` active change block を維持する。確認を開いた状態や経過時間だけで POST しない。

2026-07-17 workspace overhaul prior design evidence (unpublished):

- 既存カレンダーは React で置き換えず、Revenue Assistant 側 DOM を左 pane として使う。React island は右 rail を描画し、選択詳細は専用 sibling container へ portal する。
- layout style は workspace root 配下へ限定し、Revenue Assistant 本体の `body`、標準 button、標準 select、標準 table、標準 calendar へ global style、CSS reset、theme class を当てない。
- calendar / rail の 2 列 layout は viewport 幅ではなく、表示中 calendar host の direct-child 構造と実際の親幅で決める。表示中の `monthly-calendar` 群、calendar cell、host identity を安全に解決でき、calendar minimum width、rail 最大幅、gap を確保できる場合だけ wide にする。
- host の安全性を確認できない場合、必要幅を満たさない場合、または mobile では stacked にする。stacked は Revenue Assistant 親の `display` / `flex-direction` を上書きせず、rail と detail の配置だけを制御する。標準 toolbar、月別優先取得 controls、inline status、footer 相当は full row とし、順序を変えない。
- 表示対象 calendar cell は、`hidden`、`aria-hidden="true"`、`display:none`、`visibility:hidden`、`opacity:0`、または layout box を持たない transition / offscreen duplicate を除外する。
- calendar 同期は、interaction generation、facility、batch、表示中 calendar element と parent、日付範囲、cell count / order / element identity を context とする。非同期取得の await 後に構造または利用者選択が変わっていれば結果を描画せず、最新 DOM へ forced resync する。無関係な class / style / child mutation だけでは処理を捨てず、stale result で target month、work state、calendar cue、workspace root を巻き戻さない。
- target month は React の controlled select とし、選択値を main module へ明示的に渡す。選択中月が候補 month options から外れた場合は `全ての月` へ戻す。
- calendar の判断 cue は日付 cell 左端の非文字 edge cue と screen-reader 用 description に限定する。description は同じ宿泊日の候補を集約し、候補総数と `判断可能` / `要確認` / `保留・直近` の日付別件数を rail と一致させる。description node は日付 link の accessible name へ混入しないよう link 外へ置く。標準の黒い値、青い `団n`、today / selected / focus / warm-cache marker、native `box-shadow` を上書きしない。既存 `aria-describedby` token を保持し、RAU token だけを追加・削除する。右下の `判` / `要` / `保` pill は使わない。
- Revenue Assistant または React 再描画で workspace root、detail、calendar cue が取り除かれた場合は、重複を作らず最新 context へ自己修復する。対象外 route または機能停止では workspace、layout 属性、cue、description token を cleanup する。empty、HTTP 401 / 403 では workspace の状態表示と safe layout を残し、calendar cue と RAU description token だけを cleanup する。
- `data-ra-rank-recommendation-ui-component` は `workspace-rail`、rail header / controls / task list、detail、review、pending、result の確認入口として使う。この prior design の確認では Classic table / row marker を条件にしないが、Classic 公開 smoke の合格条件を変更しない。
- evidence は選択中 candidate だけを hydrate する。React の再描画で data adapter、candidate scoring、API request を重複実行しない。
- desktop と narrow layout の両方で、task selection、3 つの work-state control、target month、Analyze、様子見、対応不要、変更内容確認、確認 cancel、最終変更の keyboard / focus / disabled 状態を verify する。
- Vite fixture は合成データだけを使い、候補あり、empty、OH / 個人 / 団体の missing / zero / large count、long room name、decision pending、rank change confirming / success / failure、HTTP 401 / 403、mobile を確認できるようにする。対象月を変えた snapshot の候補日、controlled select、calendar cue source が同じ `YYYYMM` で、対象月件数が work-state 件数合計と一致し、日付別 cue の総数 / 状態別件数 / dominant state / 読み上げ文言が候補と一致することを contract check で固定する。実 DOM 上の cue 移動と標準表示の不変は Browser fixture で確認する。実データ、認証情報、API response body、価格や在庫の非公開データは保存しない。
- write fixture は確認 region を開いた後に 5 秒以上待っても送信 count が 0 のままであること、cancel でも 0 のままであること、最終 button の明示押下で mock submit が 1 回だけ発生することを確認する。fixture から live endpoint は呼ばない。

2026-06-01 UI overhaul 契約 (2026-07-17 layout / rank-write interaction superseded; historical):

- トップ料金調整候補 list の design token は、`data-ra-rank-recommendation-list` 配下の CSS custom properties と component class に限定する。Revenue Assistant 本体の `body`、標準 button、標準 select、標準 table、標準 calendar へ global style、CSS reset、theme class を当てない。
- `data-ra-rank-recommendation-ui-component` は、配布版 smoke と fixture 確認で UI 実装漏れを検出するための marker として使う。対象は summary、control group、table、row layout、row actions、popover、tooltip、pending notice、status message である。既存の `data-ra-rank-recommendation-react-island`、row、button action、preview host selector は維持する。
- 候補 row は、desktop 幅では `優先度`、`判断`、`宿泊日`、`部屋タイプ`、`現ランク`、`推奨`、`根拠`、`状態`、`操作` の 9 列を基本にする。従来の `宿泊まで`、`データ`、`前回変更` は一覧上の独立列から外すが、title、tooltip、meta text として保持する。
- narrow 幅では、row を block layout にし、各 cell の `data-ra-rank-recommendation-cell-role` から表示 label を出す。目的は、長い roomGroup 名、pending、error、preview open の状態で text overlap と操作不能を避けることである。
- Select と Segmented Control は、既存 native select と自前 control primitive を使う。新しい UI library package はこの契約では追加しない。追加 package が必要になった場合は、用途、置き換える UI、採用理由、代替案、exact version、lockfile 差分、license、repository、dependencies、install / postinstall script、bundle size 差分、rollback 条件、Tampermonkey 配布版 smoke を同じ判断単位で確認する。
- pending、confirmation、warning、error、empty の表示は、RAU root 配下の token と component class で揃える。ただし、5 秒 pending、取消、送信直前 current rank 再取得、rank status 再取得、同一 `stayDate x roomGroup` pending block、HTTP 401 / 403 / その他 status の区別は変更しない。
- top list 本文には、金額、差額、percent、forecast 数値、sales / ADR 数値、競合価格の金額を直接表示しない。これらを表示候補に戻す場合は、入力データ、比較対象、判断に使う条件、誤読を避ける表示単位を別 task で先に決める。
- Vite fixture は dev-only UI regression gallery として、empty、loading、確認前、確認後、decision pending、rank change pending、rank change error、long room name、preview open などの合成状態を並べて確認する。実データ、認証情報、API response body、価格や在庫の非公開データは fixture へ保存しない。
- 配布版 smoke の top mode は、RAU root、React marker、候補 row、主要 control、UI component marker、console / page error 0 件、監視対象 write API POST 0 件を確認する。UI marker が不足する場合は、Tampermonkey 未更新、userscript 未発火、React hydration 未完了、component 実装漏れを分けて確認する。

UI ライブラリ候補の評価基準:

- bundle size と tree-shaking 可能性。Tampermonkey userscript の配布 bundle に入るため、必要 component だけを取り込めることを優先する。
- CSS 衝突。Revenue Assistant 本体 DOM と同じ page に挿入されるため、global CSS や theme class の前提が強い候補は避ける。
- unstyled / headless 対応。RAU 側の既存 CSS と `data-ra-*` selector を維持できることを優先する。
- keyboard 操作と accessibility。button、popover、dialog、menu、tabs、select の focus、Escape、aria 属性を確認する。
- Tampermonkey 配布との相性。Portal の挿入先、z-index、Shadow DOM 非利用、CSP、bundle size を確認する。
- 供給網リスク。license、repository、maintainer、dependencies、install / postinstall script、version pin、lockfile 差分、`npm audit` を確認する。
- 承認なしでできるのは、公式 docs、npm metadata、package size、license、dependencies、install script 有無の調査までである。dependency 追加、lockfile 更新、UI component 置き換えは利用者承認後に行う。

2026-05-31 時点の候補比較:

| 候補 | 使える component | 使わない component | 供給網上の注意 | Tampermonkey userscript での懸念 | 判断 |
| --- | --- | --- | --- | --- | --- |
| Radix UI `@radix-ui/react-popover` | Popover、Dialog、Tooltip、Select を個別 package で検討できる | CSS theme、全面的な component suite 置き換え | npm metadata では `@radix-ui/react-popover` は MIT、15 dependencies、unpacked size 91.3 kB、version `1.1.15`。install / postinstall script は確認対象 metadata には出ていない。`npm audit` は 0 vulnerabilities | Portal と z-index、既存 details / tooltip との event 競合、複数 Radix package を入れた場合の依存増加 | 採用候補。最初の production 接続対象は booking curve 要点 popover 1 件だけに限定する |
| Ariakit `@ariakit/react` | Dialog、Popover、Menu、Select、Combobox などの headless component | 全面的な toolkit 導入 | npm metadata では MIT、1 dependency、unpacked size 273 kB、version `0.4.18` | API 面は広いが、userscript で必要な部品より大きくなりやすい | 保留候補。dependency 数は少ないが、最初の primitive には過剰 |
| React Aria Components `react-aria-components` | Button、Popover、Dialog、Select、Tabs など accessibility 重視の unstyled component | 国際化や日付系を含む広い component 群 | npm metadata では Apache-2.0、29 dependencies、unpacked size 4.39 MB、version `1.12.1` | internationalization 依存と package size が大きく、Tampermonkey 配布に対して初期導入が重い | 不採用寄りの保留。accessibility は強いが、今回の小さい primitive 試験には重い |
| Headless UI `@headlessui/react` | Dialog、Popover、Menu、Tabs など | Tailwind 前提の例をそのまま使うこと | npm metadata では MIT、5 dependencies、unpacked size 1.01 MB、version `2.2.7` | Tailwind と組み合わせる説明が多く、RAU の既存 CSS へ最小導入するには検証が必要 | 保留候補。Tailwind を入れない前提では最初の候補にしない |

調査出典:

- Radix UI `@radix-ui/react-popover`: `https://www.npmjs.com/package/@radix-ui/react-popover`
- Ariakit `@ariakit/react`: `https://www.npmjs.com/package/@ariakit/react`
- React Aria Components: `https://www.npmjs.com/package/react-aria-components`
- Headless UI `@headlessui/react`: `https://www.npmjs.com/package/@headlessui/react`

月次実績画面の React 化候補:

- React 化候補は、`日次差分` compact view の summary、展開状態、将来の filter / expand 操作である。これらは入力が月次 preview model に閉じ、Revenue Assistant API adapter や monthly snapshot schema を component に入れずに表現できる。
- 素の DOM のままにする候補は、現行の `LTブッキングカーブ` SVG graph、tooltip、background prefetch status である。理由は、chart 本体と tooltip は既に月次 module 内で完結しており、React 化すると snapshot 読み取りと描画 timing の責務境界を再設計する必要があるためである。
- 先に仕様確認が必要な候補は、月次 graph 本体、過去 batch 履歴比較、月次実績を料金調整候補 scoring へ接続する処理である。これらは入力、保存世代、出力の契約が未確定であり、React 化の前に spec を固定する。

## Lifecycle

status は次を持つ。

- `active`
- `snoozed_by_user`
- `dismissed_by_user`
- `resolved_by_rank_change`
- `expired`
- `suppressed_by_cooldown`

消込規則:

- 同じ `stayDate x roomGroup` で、recommendation `generatedAt` より後の rank change が確認されたら `resolved_by_rank_change` にする。
- 完全削除ではなく状態更新にする。
- future scoring と精度評価に使うため、`active -> user decision -> resolved / expired` の履歴を残す。
- `expiresAt` は、stayDate が過ぎた、asOfDate が古くなった、または reasonFingerprint の前提が変わった場合に使う。

## Pending UI And Row Visibility

`様子見` と `対応不要` は、押下直後に確定しない。5 秒の in-memory pending state に入り、選択詳細に残り秒数 text、progress ring、`取消` button を表示する。progress ring は text と同じ `commitAt` と 5 秒 duration から計算し、表示補助だけに使う。progress ring は pending 秒数、保存条件、decision lifecycle を変更しない。

`様子見` と `対応不要` は、5 秒満了後に browser-local decision record の保存へ進む。保存が成功した場合、次の rank recommendation 再同期で既存の user decision lifecycle filter により対象行を非表示にする。保存に失敗した場合は、失敗を console warning に残し、次の再同期で候補が再表示され得る状態を維持する。

rank 変更は 5 秒 timer で送信しない。`変更内容を確認` で最終確認 region を開き、`この内容で変更する` の明示押下後にだけ送信前 guard へ進む。送信前 guard、POST、反映確認のいずれかに失敗した場合、対象候補を隠したままにせず、同じ選択詳細または次の再同期後の task で失敗状態を確認できるようにする。送信成功または反映確認済みの場合は、既存の resolved rank change filter により対象候補を非表示にする。

## Current Rank Occupancy Display

トップ decision workspace の選択詳細では、current rank と在庫内訳を分けて表示する。在庫は `OH current / キャパ max` とし、OH は `/api/v1/suggest/output/current_settings` の `max_num_room - remaining_num_room` で計算する現在の使用済みまたは確保済み室数、キャパは同じ response の `max_num_room` を指す。

個人と団体は、booking curve の `transient` と `group` からそれぞれ直接取得した現在値を `個人 n`、`団体 n` として別表示する。`all - group`、`OH - 団体`、`キャパ - remaining` などの差し引きで個人または団体を推測しない。`remaining_num_room`、`max_num_room`、`transient`、`group` の各値が未取得または不正な場合は、該当項目を `未取得` とする。0 は有効値として表示する。これらは UI 表示用であり、candidate scoring、priority、confidence、reasonFingerprint、rank change payload には使わない。

トップカレンダーの標準画面由来の黒い数値は、OH と同じ source / semantic であることを確認できていないため relabel しない。カレンダーでは既存の黒い数値と青い `団n` を維持し、OH / キャパ、個人、団体の明示は選択詳細で行う。

## Competitor Baseline Deviation

現行の `ownPricePositionSignal` は、現在の自社最安値と現在の競合中央値を比較して `own_price_low_against_competitors`、`own_price_near_competitors`、`own_price_high_against_competitors` を作る。これは現在値の単発比較であり、施設が通常から競合より少し安く売る方針なのか、今日だけ通常方針から外れているのかを区別しない。

今後の `通常時平均との差分` 方式では、入力を次のように分ける。

- 現在値: 同じ `stayDate`、人数、食事条件、部屋タイプ scope の `自社価格 / 競合中央値`。
- baseline: 過去または lead time 別の公式 `価格推移` record、または同じ条件 signature の競合価格 snapshot から作る通常時の `自社価格 / 競合中央値` の中央値を第一候補にする。
- 比較条件: 施設 ID、宿泊日、lead time bucket、曜日、人数、食事条件、部屋タイプ、競合施設集合、取得時点の古さ、比較可能 record 数。
- 出力: 現在値から baseline を引いた乖離量、比較可能人数数、比較 record 数、diagnostics、reasonCodes、priority / confidence の小さな補正候補。

初期設計では、公式 `価格推移` の `price-trend-records` を第一候補にする。理由は、同じ宿泊日の lead time 別系列を保存済み store から読め、現在値だけではなく通常時相当の相対距離を作りやすいためである。既存 `competitor-price-snapshots` は、同じ検索条件 signature と競合施設集合がそろう場合に fallback として扱う。価格推移 record が未保存、取得中、取得失敗、89 日より先で公式側に data がない、または条件が一致しない場合は、補正せず diagnostics に残す。

baseline の比較単位は、初期実装では `facility x guestCount x mealType x roomType x leadTimeBucket` を第一候補にする。ただし、Revenue Assistant の `roomGroup` と `jalan` 側の room type 対応 source が未確定な場合は、roomGroup 単位の強い補正を行わず、`competitor_price_room_group_scope_unconfirmed` または baseline 用 diagnostics を残す。weekday は baseline の補助 bucket とし、record 数が不足する場合は weekday を外した baseline へ下げる。

補正を使う場合は、action を新規作成または反転しない。`raise_watch` に対して、現在値が baseline より自社安めへ大きく乖離していれば上げ補助、baseline より自社高めへ乖離していれば抑制候補にする。`lower_watch` に対して、現在値が baseline より自社高めへ大きく乖離していれば下げ補助、baseline より自社安めへ乖離していれば抑制候補にする。補正幅は既存 `RAU-RR-53` の小補正と同じく小さくし、推奨レート金額、金額差、percent は top list 本文に直接表示しない。

比較不能時の diagnostics 候補は、`competitor_baseline_price_trend_missing`、`competitor_baseline_snapshot_missing`、`competitor_baseline_record_count_low`、`competitor_baseline_condition_mismatch`、`competitor_baseline_competitor_set_mismatch`、`competitor_baseline_room_group_scope_unconfirmed`、`competitor_baseline_stale` とする。

## Operation History Learning And Cooldown Customization

操作履歴を使う候補品質改善は、browser-local record と既存 reasonFingerprint / diagnostics を使う設計候補として扱う。外部サービスへ送る機械学習、個人情報や予約情報の保存、自動反映、自動 suppression は行わない。

入力候補は、`様子見`、`対応不要`、rank 変更実行、rank 変更取消、送信前 guard 失敗、反映確認失敗、reasonFingerprint、capacity、reference deviation、競合価格 baseline、confidence 表示段階である。`様子見` は一時的な見送りであり false positive とは扱わない。`対応不要` は同じ reasonFingerprint の false positive 候補として扱える。rank 変更実行は、利用者が候補を実務上採用した signal として扱える。rank 変更取消、guard 失敗、反映確認失敗は候補品質よりも操作安全性や同時更新の問題を示す可能性があるため、候補抑制の強い根拠にしない。

初期判断では、操作履歴から自動 suppression を実装しない。実装へ進む場合は、保存 schema、互換性、削除方針、表示説明、評価方法を別 task に分ける。代替策として、学習化ではなく利用者が明示設定した cooldown を使う。設定候補は `長め`、`ふつう`、`短め`、`任意日数` とし、設定粒度は全体設定、部屋タイプ別設定、LT 別設定を比較する。LT は `lead time` の略で、宿泊日までの日数を指す。

全体設定は実装が小さく、誤設定時の影響範囲を説明しやすいが、特定 roomGroup だけを調整できない。部屋タイプ別設定は小キャパや特殊部屋タイプの再表示頻度を調整しやすいが、roomGroup 名変更や施設差で設定管理が複雑になる。LT 別設定は直近日程と先の日程で異なる判断間隔を持てるが、範囲ブロックの定義を誤ると候補が見えにくくなる。任意日数は自由度が高いが、極端な値による未検証 suppression を避けるため、上限、reset 操作、diagnostics 表示を必須にする。

cooldown 設定を実装する場合でも、送信前 guard の無効化、任意式入力、JavaScript 入力、自動反映、未選択行の送信は行わない。候補に設定が影響した場合は、diagnostics または候補行の補助表示で、どの設定が再表示または非表示期間に影響したかを説明できるようにする。

## Future Bulk Apply

bulk apply は将来候補として残すが、first phase では非目標とする。

2026-05-28 時点の feasibility:

- current rank は `/api/v1/suggest/output/current_settings` から取得候補を確認済みである。
- rank ladder 候補は `/api/v1/rank_sequences` から取得候補を確認済みである。
- 反映許可候補は `/api/v1/lincoln/suggest/reflection_allow?suggest_calc_datetime=...` の `is_allowed` として確認済みである。
- write endpoint 候補は JavaScript bundle 内で確認したが、実行していない。request shape、必要 header、CSRF、provider 差、権限差、partial failure、同時更新、rollback、標準 UI との競合条件は未確認である。
- rank price table と現在販売中価格は、`RAU-RR-36` の追加確認後も、推奨レート金額を導出できる入力としては未確認である。
- user decision、cooldown、dismissed、resolved の browser-local lifecycle は first phase の decision workspace で維持する。ただし、bulk apply 用の preview、複数選択状態、反映結果保存、部分失敗保存は未実装である。
- 以上により、`RAU-RR-11` の結論は `not-now` とする。bulk apply は future candidate のまま残すが、first phase では button も API 実行も追加しない。

検討できる条件:

- recommendation の精度が実データで確認されている。
- current rank が取得できる。
- rank ladder と隣接 rank が取得できる。
- rank 反映 endpoint と request shape が確認されている。
- Revenue Assistant 側の安全制約と権限範囲が確認されている。
- user decision、cooldown、resolved、dismissed の状態管理が実装されている。

必須 guardrail:

- 反映直前に current rank を再取得する。
- recommendation `generatedAt` 以降に別 rank change がないか確認する。
- `snoozed_by_user`、`dismissed_by_user`、cooldown 中、low confidence、small capacity、group-driven の候補は一括対象から外す。
- 推奨は隣接 rank のみに限定する。
- 全件 preview を出す。
- 利用者が明示選択した行だけ反映する。
- 部分失敗時の結果を保存する。
- 自動反映ではなく、user-confirmed bulk apply とする。

## Implementation Order Candidate

現在の実装順は次の通りとする。Task IDと詳細は[現行仕様/課題](https://github.com/NemuKei/revenue-assistant-userscript/issues/29)を正とする。旧`RAU-RR-*`順序はClassic候補listを前提にした履歴であり、Nextの実行queueには使わない。

1. 保存済みbooking curveを起点に全件再取得を差分取得へ置き換え、Classic互換sourceもreadonly seedとして再利用する。
2. Classicの可視UIをbaselineに、route遷移、tab切替、filter / toggle、再描画で生じる重複・消失・stale表示を個別に修正する。
3. Topでは表形式候補を戻さず、基準日と類似日候補の見つけやすさ、比較材料の充足、Analyzeへの到達時間を実画面で確認する。
4. 推奨金額、Revenue Assistant write、自動反映、一括反映は別仕様・別承認まで実装しない。

## Open Questions

1. rank 別、日付別、roomGroup 別の price table は取得できるか。
2. Revenue Assistant への rank 反映 API 候補は存在するが、request shape、権限、CSRF、同時編集時の挙動、安全制約、partial failure は何か。
3. `reflection_allow.is_allowed` が false のとき、標準 UI と API はどのように反映を止めるか。
4. 現在販売中価格の全体像は取得できるか。
5. プラン別、人数別、食事条件別の価格と rank の関係は取得できるか。
6. 小キャパの eligibility threshold は何室以下、または残室率何%以下を初期値にするか。
7. 様子見 cooldown の LT 帯別 default duration をどう設定するか。
8. reasonFingerprint に含める reasonCodes、threshold、data version、scoring version の境界をどう切るか。
9. weekday context で祝前日、連休、イベント日を扱う場合、どの確認済み source を使うか。
10. 競合価格内自社料金位置を roomGroup 別に強める場合、Revenue Assistant の roomGroup と `jalanFacilityRoomType` をどの確認済み source で対応づけるか。`RAU-CP-23` では top preview 表示上の `confirmed` / `ambiguous` / `unknown` は導入したが、これは表示絞り込み用の保守的な分類であり、候補方向や confidence 補正へ使う source にはしない。
11. `RAU-FC-03` の実データ評価で、forecast diagnostics を priority / confidence に接続できるだけの安定性があるか。

## References

- Overview: `docs/spec_000_overview.md`
- Analyze 画面仕様: `docs/spec_001_analyze_expansion.md`
- Booking curve core logic: `docs/spec_002_curve_core.md`
- 判断原則: [現行仕様/課題](spec_000_overview.md)
- 判断記録: [現行仕様/課題](spec_000_overview.md)
- 現在地: [現行仕様/課題](https://github.com/NemuKei/revenue-assistant-userscript/issues/29)
- 実行順: [現行仕様/課題](https://github.com/NemuKei/revenue-assistant-userscript/issues/29)
