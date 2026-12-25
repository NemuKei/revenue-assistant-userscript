# spec_001_analyze_expansion

## Purpose

analyze 日付ページで、団体室数の把握と販売設定の差分確認を 1 画面で行えるようにする。

この仕様は、現在の実装済み範囲と、残っている拡張候補の境界を定義する。

## Target Screen

- パス: `/analyze/YYYY-MM-DD`
- 前提: レベニューアシスタントは single-page application（ページ全体を再読み込みせずに画面を書き換える方式）として再描画される
- 要求: 初回表示だけでなく、画面内遷移、タブ切替、再描画、フォーカス復帰でも表示が壊れないこと

## Next Analyze Interactive Performance Contract

TopからAnalyzeへ進む一連のSLO、計測母集団、privacy-safe markerは`docs/spec_003_rank_recommendation_signal.md`の`Next Operational SLO v0.1`を正とする。このsectionはAnalyzeの取得順と現行実装との差を所有する。

公開Next `0.2.0.27`までのbooking curve queueは、`critical-current`、`visible-current`、`selected-reference`、`visible-reference`、`background`の順に開始するが、TopとAnalyzeが同じ`requestCount`、bootstrap 800 / daily 200を共有する。次の契約では、単一coordinatorとpriority queueを維持したままrequest-count budgetだけを分ける。Top backgroundはbootstrap 800 / daily 200のままとし、Analyze foregroundはこのcounterを消費せず、Topが上限へ達しても`budget-reached`で停止しない。

Analyzeの件数上限なしは、現在のstay dateでhotel / 確認済みroom currentを描画し、利用者が選んだroomのrecent / seasonal referenceとrank markerを確定するためにpure plannerが生成した有限のdue taskだけを指す。未選択room reference、画面外日、半年coverage、学習用backgroundをAnalyze枠へ混ぜない。due判定、Classic / Next reuse、source dedupeを通し、同じsourceを再取得しない。Topの自動backgroundは50ms以上 / concurrency 20以下、AnalyzeまたはTopの明示操作で生じるforegroundは35ms以上 / concurrency 20以下とする。401 / 403 / 429即停止、連続3 error停止、同一run retryなし、document hidden / route / facility / as-of変更abortは共有する。401 / 403 / 429の停止はpage reloadまで解除せず、route / hidden / facility / as-of変更やscope操作で再開しない。連続3 error停止は同じcontextでは同一page session中に再開しない。Analyze critical / selected taskがpendingの間は新しいTop backgroundを開始せず、開始済みrequestはpriority elevationだけを理由にabortしない。

販売設定はhotel currentをcriticalとして先に描画し、その後の全確認済みroom currentを逐次awaitせず同時にqueueへ入れる。初期の未選択room cache readはtarget stay dateのcurrent sourceだけへ限定して並列に行い、現在値と1 / 7 / 14 / 30日前差分をbatch完了後の1回描画で確定する。未選択roomの直近型 / 季節型reference sourceはlocal cacheからも初期読込せず、利用者が一覧で部屋を選んだ場合だけ、そのscopeの保存済みreferenceを読んでqueued currentをcritical、referenceをselectedへ昇格または追加する。local read profileが異なる同一scope loadは、current-only resultでfull resultをdedupeまたは上書きしない。全roomの完了を個別curveのbarrierにせず、reference未読を空、取得済み、decision-readyへ読み替えない。hotel referenceはcurrent後とし、同じtaskはdedupeし、priority elevationだけを理由にactive requestをpreemptしない。route / facility / as-of / visible-range context変更では従来どおりqueued / in-flightをabortする。entry内のacquisition runtime、Top lens、Analyze booking curve / sales settingは別data sourceからfacility / current settings contextを確認するため、同じexact contextのGETが重なる可能性は残る。booking curve、競合価格、90日価格推移も独立schedulerのままで、active tabのforegroundを画面横断で保護するadmission controlはまだない。

currentがdueでも同じfacility / stay date / scopeの有効な保存済みsourceがある場合は、network完了をcache readのbarrierにせずlast-known curve / summaryを先に描画する。更新中であることは文で示さない。fresh source保存時は更新されたscope keyだけをpage memoryの通知へ渡し、250ms程度で重複をまとめ、そのscopeだけを再読込して全chart描画を1回行う。未選択roomのdirty refreshはcurrent-onlyを維持し、hotel、選択中のroom、一度full化済みのroomだけfullで再読込する。currentが揃い、referenceだけが不足しているscopeでは、保存通知のたびに読み直さない。不足していたreferenceがすべて保存、失敗、中断のいずれかになった時点で、1回だけ読み直す。保存間隔がtimerより長くなると1件ごとに全件を読み直し、その処理が後続の保存も遅らせるため、通知の間隔では判定しない（2026-12-25に実画面で確認）。保存済みreferenceは初回full loadで先に描画し、current-only、current due中、fallback通知が混在するdirty集合はこの待ちへ巻き込まない。scopeを特定できないfallback通知だけはactive scope全体を同じprofile規則で再読込する。保存済みsourceがないcold scopeは0で埋めず、確保済みの行に淡い棒を出し、取得完了したscopeから順に値へ替える。stale-revalidating paintをdecision-readyの`overallSettled` / `allRoomSummarySettled` / `selectedRoomCurrentSettled`へ数えず、これらはcurrent due 0かつ既存のexact current条件を満たした時だけreadyとする。この順序変更でcandidate task、request数、endpoint、保存schema / retentionを増やさない。

booking curveの`開始間隔 / concurrency`は、同じdue task集合をどの時間密度で開始するかを制御する。`取得対象 / due判定 / session上限 / 表示外scope`は計画task数とsession最大件数を制御する別契約である。開始間隔だけを短くしてbootstrap 800 / daily 200、interactive reserve 32、due task集合を維持する試験は、計画taskやsession cap、半年coverageを増やす変更と同一視しない。ただしroute / hidden abortまたは429 responseが返るまでの短い時間窓では、実際に開始済みとなる件数とin-flightがcontrolより増え得る。profileごとにplanned / started / aborted、開始間隔、最大同時数、HTTP status、stop reason、interactive latencyを測り、段階的に切り替える。

最適化は次の順で行う。

1. `RAU-PERF-20`でNextへelapsed time / count / fixed enumだけの計測を追加し、request対象、件数、開始間隔、concurrency、保存schema、表示順を変えず、Top / Analyze / 競合価格のwarm / revalidate baselineを取る。
2. `RAU-PERF-21`では、request上限を維持したままbooking curve queueを`critical-current`、`visible-current`、`selected-reference`、`visible-reference`、`background`へ分けた。明示選択したscopeのpending taskはpriorityを上げるが、同じcontextでactiveなrequestはpriority elevationだけを理由に中断しない。未選択room referenceをopen時まで遅延し、hotel referenceがroom currentを待たせるhead-of-line blockingを外した。公開Next `0.2.0.26`への反映と100ms / 30 live controlまで完了し、後続のpace候補は別request profileへ分ける。
3. 公開Next `0.2.0.27`の`RAU-PERF-21B`第一段階では、queue順変更と切り分けてrequest開始間隔50ms / concurrency 20のprofileを使う。`RAU-PERF-21`を100ms / 30で公開・検証したcontrolに対して、理論開始rateを最大10件/秒から20件/秒へ上げる。bootstrap 800 / daily 200、background実効768 / 168、interactive reserve 32、取得対象、due判定、保存、停止条件は変えない。SLO complianceに必要な20 sampleとは分け、controlで通常利用由来のNext booking curve GETを合計50件以上、HTTP / runtime error、401 / 403 / 429、Revenue Assistant write 0で観測した後に公開した。採用判定は次項のinstalled candidate live gateを別に通す。
4. control / 50ms candidateそれぞれで対応するTop / Analyze操作を各3 controlled run以上行い、candidateの少なくとも1つの自然な連続windowで20 request starts以上またはconcurrency 10以上、最大同時20以下、HTTP / runtime error、401 / 403 / 429、Revenue Assistant write 0、標準UIとSLO milestoneの非悪化を確認する。candidate合計50 GETだけを細切れwindowで満たした場合は採用済みとしない。これを満たしてもSLO complianceの20 sample未達cohortはprovisionalを維持する。50ms / 20はcold Top 768 start、最大同時20、最短51ms、対象error / write 0の自然な連続windowを通過した。
5. `RAU-PERF-22`では、Top background counterとAnalyze foregroundを分離し、Analyzeは固定request-count ceilingを持たない。販売設定のroom currentを並列queue / progressive描画へ変える。currentがdueでも同じfacility / stay date / scopeの有効な保存済みsourceがある場合は、そのlast-known curve / summaryを先に描画し、fresh currentは同じqueueで非同期にrevalidateする。`D-20260813-007`の目的、対象endpoint、before / after、storage unchanged、負荷guard、停止、rollback、利用者承認をYellow zone contractとし、実装後はcold / delta双方をlive markerで確認する。
6. `RAU-PERF-23`では、公開Next `0.2.0.29`の選択room referenceがplanned 67、12,418ms、最大同時20まで達した自然利用sampleと、利用者の取得中jank報告を根拠に、Top backgroundを50ms / 20のまま維持し、有限foregroundだけを35ms / 30へ分ける。Top backgroundは可視hotel currentを全日分先に開始して団体cueを早く埋め、その後room currentへ進む。Analyzeは保存通知のscopeだけを再読込し、250ms内の複数通知を1回の描画へまとめる。取得対象、due判定、Top 800 / 200、storage / retention、retry / stopは変えない。
7. 公開Next `0.2.0.30`のホテル関西liveでは35ms pace、全件GET / HTTP 200、error / write 0を確認できた一方、foreground最大同時30の取得中に軽量DOM応答がidle最大31msから4,123msへ悪化し、3秒timeoutも再現した。開始間隔35msは維持し、foreground concurrencyだけ20へ戻す。request profileを分け、再公開後に同じ操作でjank、selected evidence、開始間隔、最大同時数、HTTP / stop、write 0を再確認する。
8. 公開Next `0.2.0.31`では最大同時20、全件GET / HTTP 200、write 0を維持したが、uncached room差分後に最大3,927msのLong Taskを3件再現した。scope保存通知後にhotel + 全roomを再計算 / 再描画していたため、通信profileは維持し、dirty scopeだけcurve modelを再構築する。room更新では全体curve DOMと無関係room DOMを再利用し、全体summary / rank overviewとdirty roomだけを更新する。初期load、rank snapshot変更、native surface再構築はfull renderを維持する。
9. 公開Next `0.2.0.32`では自然な差分64件を持つ2 roomの根拠表示が1,488〜1,658ms、Long Task 0へ改善した一方、初期6 room summaryがcache sourceだけで7,258msだった。`RAU-PERF-24`では通信profileを維持し、未展開roomの初期local readをcurrent sourceだけへ狭め、card open時に初めてfull referenceをhydrateする。公開後に選択room根拠が5秒を超え、jankなしでrequest concurrencyが律速と確認できるまで、同時実行数を20から増やさない。
10. 公開Next `0.2.0.33`では翌日宿泊日のoverall 790ms、6 room summary 3,332ms、room current 16ms、selected evidence 2,478msまで短縮したが、reference 62件の連続保存中にfull scopeを反復hydrateし、Long Task最大1,006ms、軽量probe最大遅延1,058msを観測した。`RAU-PERF-25`では通信profileを維持し、currentがsettle済みのfull reference batchだけをtrailing debounceへ変え、静止後の1回でfresh evidenceを反映する。公開Next `0.2.0.34`ではoverall / 6 room summary各20ms、room current 22ms、selected evidence 1,535ms、reference planned / started 62 / 62、最大同時20、scheduler error / stop 0だった。一方、120回の軽量marker readは最大833ms、500ms超8回で、今回のBrowser経路では`PerformanceLongTaskTiming`件数とnetwork / write streamを取得できなかった。jank解消を断定せず、`RAU-PERF-26`でmain-thread stallのphaseを分けるまで同時実行数を20から増やさない。
11. `RAU-PERF-26`では公開Next `0.2.0.34`に残った500〜833msの操作応答遅延を、request密度を変えずにphase別へ分ける。performance marker schemaを`rau-next-performance-v2`へ上げ、`responseRead`、`responseParse`、`responseCompact`、`sourceRead`、`sourceBuild`、`sourceWrite`、`storedNotify`、`acquisitionPublish`、`referenceRead`、`curveBuild`、`curveRender`、`markerPublish`だけを固定phaseとして、operation中のcount / total ms / max msをpage memoryへ集計する。`responseRead`、`sourceRead`、`sourceWrite`、`referenceRead`は非同期I/Oのwall elapsedであり、並行区間のtotalは重複し得るためmain-thread CPU時間へ読み替えず、同期phaseのmax / totalとLong Taskを合わせて原因を判断する。Long Taskはobserverの`active / unsupported / error`、count / total ms / max msだけを同じrunへ持ち、context開始前のentryを混ぜない。phase計測はrequestごとのmarker DOM書換えを増やさず、終端milestoneまたはcoalesced flushで反映する。施設、stay date、room、価格・在庫、request / response body、storage key、raw entry、URLは保持しない。公開Next `0.2.0.36`のwarm liveではbooking acquisition 0件でも初期`curveBuild` 4回 / 3,700ms、最大1,579msとLong Task最大1,599msが一致し、room openでも`curveBuild` 756msとLong Task最大814msが一致したため、通信ではなくcurve model構築を主因とする。
12. `RAU-PERF-27`ではrequest profileを維持し、初期hotel curveをroom batch完了時に再構築せず、rank loading / settledでcurve modelを更新する対象を実際に開いているroomへ限定する。reference inputは画面に表示する`全体 + 選択中の個人または団体`の2 segmentだけをmaterializeし、直近型はobservationをLTで1回index化して各tickへ再利用する。current / recent / seasonal、rank marker、source count、欠損理由、scope別差分描画は維持する。foreground 35ms / concurrency 20、Top 50ms / 20、task集合、endpoint、保存schema / retention、retry / stop、Revenue Assistant write 0は変更せず、公開liveでLong Taskと`curveBuild`低下を確認するまでconcurrencyを増やさない。
13. 表示範囲外の半年取得`RAU-WC-34`は、SLO baselineとforeground保護を先に通し、余力だけを使う別scheduler / cadenceとして扱う。半年coverageの完了をTop / Analyze描画のbarrierにしない。

Analyzeの完了点は、route全体の「全部取得」1点へまとめない。`shell`、`overall current`、`selected room current`、`selected room reference / rank marker`、`all room summary`、`competitor cache`、`competitor fresh`を分ける。room数が多い場合も、全room summary / 未選択room referenceをhotel summaryまたは明示選択roomのbarrierにしない。partial、empty、error、auth stop、rate-limit stopをdecision-readyへ数えず、判断に必要なfieldが欠ける場合は不足理由を`explanation latency`として別計測する。exact source / room coverageはlatencyと別の分子・分母で確認する。

## Data Sources

### Calendar / Group Data

- `/api/v4/booking_curve?date=YYYYMMDD`
  - ホテル全体の booking curve を取得する
  - `booking_curve[].group.this_year_room_sum` からホテル全体の団体室数を取る
- `/api/v4/booking_curve?date=YYYYMMDD&rm_room_group_id=<id>`
  - 室タイプ別の booking curve を取得する
  - `booking_curve[].group.this_year_room_sum` から室タイプ別の団体室数を取る
- `/api/v4/booking_curve` の response は、ホテル全体と室タイプ別で同じ形として扱う
  - top-level には `booking_curve`、`stay_date`、`last_year_stay_date`、`max_room_count` がある
  - `booking_curve[]` の各 point には `date`、`last_year_date`、`all`、`transient`、`group` がある
  - `all`、`transient`、`group` には少なくとも `this_year_room_sum`、`last_year_room_sum`、`two_years_ago_room_sum`、`three_years_ago_room_sum`、`this_year_sales_sum`、`last_year_sales_sum`、`two_years_ago_sales_sum`、`three_years_ago_sales_sum`、`this_year_adr`、`last_year_adr` がある
  - 売上と ADR は Analyze 日付単位の取得元として使える。Chrome CDP で 2026-04-30 のホテル全体と室タイプ別 `rm_room_group_id` 指定の両方で、`this_year_sales_sum`、過去年売上、`this_year_adr`、`last_year_adr` が返ることを確認した
  - `batch-date` は `/api/v4/booking_curve` の response には含まれない。取得時点や cache 分離に必要な `batch-date` は、既存の同期文脈または cache key 側の値として扱う
- `/api/v1/booking_curve/rm_room_groups`
  - 室タイプ一覧と `rm_room_group_id` を取得する
- 当日点が `null` の stay_date があるため、表示時は `date <= stay_date` の最新非 null 値へフォールバックする

### Sales Setting Data

- `/api/v3/lincoln/suggest/status?filter_type=stay_date&from=YYYYMMDD&to=YYYYMMDD`
  - 対象 stay_date の反映済み販売設定履歴を取得する
  - 各要素には `rm_room_group_id`、`rm_room_group_name`、`accepted_at`、`before_price_rank_name`、`after_price_rank_name`、`reflector_name` が含まれる

### Facility Identity

- `/api/v2/yad/info`
  - 施設識別子を取得する
  - キャッシュキーを施設単位で分離するときに使う

## Delivered Behavior

### Monthly Calendar

- 各日付セルへ団体室数を表示する
- 団体室数表示の visible / hidden を切り替えるトグルを提供する
- React 再描画や月送り後でも、対象セルへ再同期する

### Sales Setting Tab

Nextの販売設定タブは、2026-12-24の利用者判断（`RAU-UX-171`）により、Classicの配置を基準にせず次の形にする。目的は、どの部屋タイプのランクを変えるかを、標準の操作部を動かさずに1つの一覧で選べるようにすることである。

- 標準の部屋card群の直前に、`部屋タイプの一覧`と`選択中の1件のbooking curve`を1組だけ置く。標準の部屋cardの中に置くのは、右の空きに出す予約の増減（`RAU-UX-176`）と`競合の最安値`（`RAU-UX-174`）だけとする。標準cardとタブを隠す、移動する、置換する処理は持たない。
- 一覧は1行1部屋タイプとし、先頭を`ホテル全体`、以降を標準cardと同じ順序にする。列は`部屋タイプ`、`販売室数`（団体込みの室数 / 定員）、`選択中の区分の室数`、`1日` / `7日` / `14日` / `30日`（それぞれの日数前からの増減。`14日`は2026-12-25の利用者判断で加えた）、`前回調整`、`ランク`、`前後7日の予約`とする。増減は、増加を緑（`#24734B`）、減少を赤（`#B34040`）で示し、0と欠損には色を付けない。
- 区分は`全体 / 個人 / 団体`から1つを選び、既定を`個人`とする。区分の室数、増減、booking curveを同時に切り替える。`全体`では区分の室数が`販売室数`と同じになるため、その列を空にする。区分と参考線の表示有無は、同じpage内で宿泊日を移っても維持する。
- `前回調整`は最新のrank変更からの経過日数で、当日は`今日`とする。`ランク`は`12→11 上げ`のように変更前後と向きを並べ、向きが解決できない場合は向きを出さない。変更履歴がない部屋は3列とも空欄にする。
- `前後7日の予約`は、調整の前の7日間と後の7日間に増えた個人予約の室数を`+3 → +5`の形で出す。値と判定は`spec_003`のpure modelを使う。判定名、次の行動、iconは表示しない。色を付けるのは判定が`意図と逆方向`の行、つまり上げたのに増えた場合と下げたのに減った場合だけとする。比較できない場合は`−`とし、理由をTooltipと読み上げ名へ置く。
- 行全体をクリックして部屋を選ぶ。部屋名はbuttonとしてkeyboardでも選べ、クリックできることをhover前から色で示す。既定の選択は`ホテル全体`とし、宿泊日を移ると`ホテル全体`へ戻す。選択で行の高さ、列幅、文字の太さを変えない。
- booking curveは選択中の区分の1 graphだけを出す。見出しの横に、現在の室数と、同じ時点の直近型・季節型との差（`直近型より +4.2`）を出し、この表示を凡例と表示切替に兼用する。差は参考線の取得が終わるまで出さない。参考線の作り方はTooltipへ置く。
- `設定へ移動`は、選択中の部屋の標準cardまでscrollするだけとし、標準の操作、focus、入力値を変えない。
- `表で見る`は同じ枠の中でgraphと表を切り替える。表は調整の履歴と全LTの値を持ち、枠の中でscrollする。切替とデータ更新で枠の高さを変えない。
- 取得前から行数とgraphの高さを確保し、名前以外は1種類の淡い棒で埋める。取得完了、保存済みsourceの再取得、部屋と区分の切替のいずれでも、標準の部屋cardの位置を動かさない。
- 一覧は標準の部屋cardと同時に出し、同時に外す。cardがDOMへ加わった時点で、browserが描画する前に一覧を置く。cardが先に見えて、あとから下がる状態を作らない。
- browserのタブを離れている間は取得だけを止め、一覧は残す。戻ったときと、別の標準タブから`販売設定`へ戻ったときは、その間に保存されたsourceを読み直し、まだ保存されていないsourceだけを取得する。15秒の待ち時間は戻った時点から数え直す。401 / 403 / 429と連続3 errorの停止は、戻っても解除しない。
- 取得中や更新中を文で知らせない。15秒待っても揃わない場合、または調整履歴の取得に失敗した場合だけ、一覧の上の確保済みの場所へ1文で知らせ、欠損を`−`にする。欠損を0へ読み替えない。
- 表示幅は標準card群の親要素の幅で決める。998px以上は一覧（幅の48%、642〜740px）とgraphを左右に並べ、それ未満は縦に積む。数値はMeiryoで表示しても省略せず、長い部屋名だけを省略して全文をTooltipへ置く。左に標準calendarがあるため、画面幅1440pxでの実効幅は約1,000pxである。
- 文字色、罫線、角の丸み、部品の高さは標準画面の実測値（文字`#555555`、罫線`#CCCCCC`、青`#2D7DC3`、角4px、高さ32px）に合わせる。
- 全体の販売室数は室タイプ別の値を合算して生成し、1部屋でも欠ける間は合計を出さない。個人と団体はhotel scopeの直接値を使う。
- 入力はNextの保存済みsource、Classic read-through seed、必要な不足tailだけに限定する。選択していない部屋のreferenceは取得しない。API、IndexedDB、session上限、重複防止、停止条件、`0日前` / `ACT`分離は変えない。

#### Booking Changes Beside Room Cards (`RAU-UX-176`)

利用者は2026-12-25に、部屋タイプごとの操作部の横でも増減を読めるようにし、上の一覧まで戻らずに済ませることを求めた。

- 標準の部屋cardごとに、見出しの行の右へ、一覧のその部屋の行と同じ値を`個人 41 1日 0 7日 +1 14日 +3 30日 +5 前回調整 3→2 上げ 前後7日の予約 +2 → 0`の形で1行に出す。`競合の最安値`と同じblockの1行目とし、置き場所、重なりの順、出し入れは同じ決まりに従う。
- 区分は一覧で選んだものに合わせ、一覧で切り替えると同時に変える。`全体`では室数を出さない。標準cardがすでに出している販売室数と、前回調整からの日数は出さない。ランクの変更履歴がない部屋では、`前回調整`と`前後7日の予約`を出さない。
- 値、色、札、欠損、取得中の棒は一覧と同じ計算結果を受け取って出し、別の取得と計算をしない。
- 標準の見出しの右端にある`最終変更履歴`の文字に届かない幅に収める。足りない場合は`前後7日の予約`、`前回調整`、室数の順に省き、増減の4つは省かない。値の位置をcardどうしで揃える。
- 競合施設が設定されていない場合も、この行は出す。

#### Competitor Prices Beside Room Cards (`RAU-UX-174`)

Nextは、2026-12-25の利用者判断により、ランクを決める場所で、その部屋タイプに当たる競合の価格を読めるようにする。利用者は、標準cardの右への配置、`販売設定`を開いたときの取得（1宿泊日につき最大7 GET、同じ日は1回）、部屋タイプごとの条件のbrowser内保存を承認した。同じ日の取り直しは、その後の承認により`RAU-UX-177`とする。

- 標準の部屋cardごとに、右の空きへ`競合の最安値`を1つ置く。標準の部品はcardの左469px（2026-12-25の実測）に収まり、`カスタム販売設定する`を開いても下へ伸びるだけなので、重ならない。標準の部品の右端から40px空け、見出しの行に予約の増減を、その下に`競合の最安値`を置く。標準の部品の幅や見出しの右端の文字が変わったときは、置き場所を合わせ直す。blockは高さ0の枠から絶対配置し、標準cardの高さ、標準の部品の位置、標準要素のstyleを変えない。標準の見出しの行はcardの全幅にわたる透明な要素（`position: relative`、2026-12-25の実測）で、同じ高さに置いた部品のmouse操作を受け取ってしまう。そのためblockは見出しの行より手前（`z-index: 1`）に置き、blockの何もない部分だけはmouse操作を受け取らず、見出しの右端にある文字の操作を妨げない。高さは224pxに固定し、最も低いcardでも次のcardの見出しに届かせない。空きが440pxに満たない場合は出さない。
- `競合の最安値`の横に、比べている条件を`シングル・1名・素泊まり`の形のbuttonで出す。その下に、条件に合う最安値を安い順に1行1施設で並べる。列は`税込価格`、`自社との差`、7日以上前の最も新しい記録からの変化（`8/5から`）とし、自社を太字と青い線で示す。空きが824px以上ある場合だけ、表の右に記録した日ごとの推移graphを出す。表は480〜560pxとし、graphに320pxを残した残りを施設名に使う。空きが904px以上あれば、22文字までの施設名を省略せずに出せる。入りきらない施設名は省略し、全文をTooltipへ置く。graph、線の種類、差の符号と色、`12/24の価格が安い順`の書き方は`RAU-UX-173`の部品と決まりを使う。
- 行は6行までとする。7施設以上ある場合は自社を含む前後の6施設を出し、見出しに`安い順（12施設中4〜9番目）`の形で範囲を示す。自社の価格がない場合は、安い5施設と自社を出す。
- 条件の既定は、標準cardの部屋名に含まれる種類から決める。人数は`シングル`と`セミダブル`を1名、`ダブル`、`ツイン`、`和室`、`和洋室`、`スイート`を2名、`トリプル`を3名、`フォース`を4名、食事は`素泊まり`とする。種類が読み取れない部屋では、推測で補わず、価格の代わりに`条件を選ぶ`のbuttonだけを出す。
- 条件のbuttonを押すと、`部屋タイプ`、`人数`、`食事`のbuttonの列を開く。1回押すごとにすぐ反映し、その部屋の条件として覚える。もう一度条件のbuttonを押すか、外を押すか、Escapeで閉じる。
- 覚える先はbrowserのlocalStorageだけとする。key `revenue-assistant:next:room-prices:v1:<facilityId>`に、標準cardの部屋名と、選んだ部屋タイプ・人数・食事の名前だけを書く。価格、予約、個人の情報は書かない。既定と同じ条件へ戻した部屋は記録から消し、残りがなければkeyごと消す。読めない値は無視して既定を使う。
- 価格は`競合価格`タブと同じ保存済みhistoryを読み、本日分がない場合と、料金を変えた後に取り直す場合（`RAU-UX-177`）だけ、同じ6 scopeの取得（`Next bounded snapshot writer contract`）を使う。取得は、標準の部屋cardが可視で、同じ宿泊日のまま1秒たってから始め、宿泊日を次々に移る間は始めない。対象は表示中の宿泊日だけとし、ほかの宿泊日を先に取らない。過ぎた宿泊日では取得せず、保存済みの価格だけを出す。
- 施設の確認は、`販売設定`の一覧が同じ宿泊日で行った結果を使い、`GET /api/v2/yad/info`を増やさない。1宿泊日の追加は`GET /api/v2/competitors` 1回と`GET /api/v5/competitor_prices` 6回まで、同時2件以下とし、保存済みの本日分を使える間は0件とする。
- 標準の別のタブへ移っても、宿泊日が同じで画面が見えている間は、始めた取得を最後まで続けて保存する。`競合価格`タブは、取ったばかりの結果をそのまま使う。宿泊日の移動、別画面への移動、browserのタブを離れたときは中断する。
- 取得に失敗した宿泊日は、`販売設定`を開き直すまで取り直さない。401 / 403 / 429の後、または3回続けて失敗した後は、pageを再読み込みするまで`販売設定`からは取得しない。
- 待つ間は施設名と価格を淡い棒で埋め、古い価格を今日の価格に見せない。取得に失敗した場合は、保存済みの価格をその日付とともに出す。保存済みの価格もない場合は、先頭のcardにだけ`競合の価格を取得できません。時間をおいて再読み込みしてください。`と出す。条件に合う価格がない部屋では`この条件の価格はありません。`とだけ出す。競合施設が設定されていない場合は、`競合の最安値`を出さない。
- 標準cardと同時に出し、同時に外す。browserのタブを離れている間は取得だけを止め、表示は残す。日本時間の日付が変わった後は読み直す。
- 標準の販売設定の操作、値、focusを変えず、Revenue Assistantへ書き込まない。価格からランクや金額を推奨しない。

#### Fetching Competitor Prices Again (`RAU-UX-177`)

利用者は2026-12-25に、料金を変えた後も当日の記録が先に取った価格のまま残り、標準の表と食い違うことを指摘した。そのうえで、`競合価格`タブは開くたびに、標準cardの横は料金を変えた宿泊日だけ取り直すこと、1回につき最大7 GETを増やすこと、その日の記録を新しい価格へ置き換えることを承認した。

- `競合価格`タブは、開いたとき（宿泊日を移ったときと、browserのタブへ戻ったときを含む）に、本日分を取ってから5分以上たっていれば取り直す。料金を変えた宿泊日では、変更より前に取った価格をすぐに取り直し、変更から1時間は1分以上たっていれば取り直す。
- 標準cardの横は、料金を変えた宿泊日だけ取り直す。予約サイトの価格が変わるまでに時間がかかるため、変更の1分後に1回、その後の1時間は`販売設定`を開いたときに5分以上たっていれば、1時間を過ぎた後は次に開いたときに1回とする。変更のない宿泊日は1日1回のままとする。
- どちらも、開いたままの間に時間の経過だけを理由に取り直さない。過ぎた宿泊日と、表示していない宿泊日は取り直さない。
- 料金を変えた時刻は、`販売設定`の一覧が読むランクの変更履歴の最新の時刻と、標準画面がこのpageでランクを送った時刻から知る。後者は、browserが持つresource timingのうち、同じoriginの`/api/v*/(lincoln|neppan|tema)/(suggest|price_ranks)`に一致するrequestのURL、終わりの時刻、statusだけを見る。header、body、応答は読まず、何も保存しない。どちらも取得を増やさない。
- 取り直す間は、その日の先に取った価格を出したままにし、淡い棒へ戻さない。届いたら値だけを差し替え、blockの高さと標準の部品の位置を変えない。
- 取り直しに失敗した場合は、記録を変えず、先に取った価格を時刻とともに出す。`競合価格`タブは`最新の価格を取得できません。10:30の価格を表示しています。`、標準cardの横は見出しを`10:30の価格が安い順`とする。
- `価格推移`タブの取得と保存は変えない。

### Booking Curve Tab

Nextのブッキングカーブタブは、2026-12-24の利用者判断（`RAU-UX-172`）により、Classicの配置を基準にせず次の形にする。目的は、この宿泊日の予約がいつもより何室多いか少ないか、いつから差がついたかを、数字で読めるようにすることである。

- 標準の部屋タイプの並びの直後、標準chartの直前に、`いつもとの比較`を1組だけ置く。標準chartはblockの高さと余白の分（約430px）だけ下がる。取得、部屋と区分の切替、表、欠損、画面幅のいずれでもblockの高さを変えず、標準chartの位置を動かさない。標準chart、部屋タイプの並び、filter、tabを隠す処理と置換する処理は持たない。
- 1つのgraphと、その真下の3行の数字で構成する。行は`現在`（室数）、`直近型より`、`季節型より`（現在との差）とし、数字はgraphの横軸の同じ日の真下に置く。日は今日と、`180 / 120 / 90 / 60 / 45 / 30 / 21 / 14 / 7 / 3`日前のうち隣と触れ合わないものとし、30日前、60日前、90日前の順に優先する。宿泊日が91日以上先の場合だけ`270 / 360`日前を加える。今日の列は面で示し、文字を大きくする。
- 今日の列の右に、残りの室数（総室数から団体込みの室数を引いた値）と、参考線が今日から着地までに増える室数（`着地まで、いつもは +4.3室`）を出す。後者は参考線の値の差であり、この宿泊日の予測として扱わない。幅が足りない場合は短い形にし、それも入らない場合は出さない。
- 差は、増加を緑（`#24734B`）、減少を赤（`#B34040`）、0と欠損を色なしとする。参考線の取得が終わるまで差を出さない。
- 部屋は標準の部屋タイプの並びに従う。標準側は選択状態を読み上げ用の属性で持たないため、背景が塗られた1件を選択中とみなし、色が変わる途中は直前の選択を保つ。名前が確認済みscopeと一意に一致する場合だけ切り替え、idを推測しない。一致するscopeがない部屋では`この部屋タイプの比較はありません。`とだけ出し、取得しない。並びがない場合、または1件も一致しない場合だけ、block内に部屋の選択を出す。
- 区分は`全体 / 個人 / 団体`から1つを選び、既定を`個人`とする。区分と参考線の表示有無は、同じpage内で宿泊日を移っても維持する。
- 行名の`直近型より`と`季節型より`は凡例と表示切替を兼ねる。線を隠しても数字は残す。
- `表で見る`は同じ枠の中で、調整の履歴と全LTの値の表に切り替える。更新でscroll位置を変えない。
- 取得前から枠、横軸、列を出し、値だけを淡い棒で埋める。15秒待っても揃わない場合と取得に失敗した場合だけ、`販売設定`と同じ文を画面に1回だけ出す。
- 直近型と季節型は過去の複数日の平均なので、途中の日数で計算した差を出さない。元データが届き続けている間は待ち、すべて揃ってから1回で出す。15秒のあいだ1件も届かない場合と、残りの取得に失敗した場合だけ、届いた分で出す。`販売設定`の差も同じとする。
- 標準のタブと同時に出し、同時に外す。browserのタブを離れている間は取得だけを止め、blockは残す。戻ったときの読み直しは`販売設定`と同じとする。
- 選択中の部屋のsourceだけを読み、選んでいない部屋のreferenceを取得しない。取得対象、API、保存schema、停止条件、`0日前` / `ACT`分離は変えない。

### Competitor Price and Price Trend Tabs

Nextの競合価格タブと価格推移タブは、2026-12-25の利用者判断（`RAU-UX-173`）により、Classicの配置を基準にせず次の形にする。目的は、自社の最安値が競合の中で何番目か、いくら差があるか、どの施設がいつ動いたかを、1つの一覧とその下のgraphで読めるようにすることである。

- 両タブで同じ部品`最安値の比較`を使い、1タブに1組だけ置く。上から、見出しと差の基準、部屋タイプと食事の絞り込み、施設の一覧、選んだ人数のgraphの順に、どれも表示幅いっぱいで置く。一覧とgraphは左右に並べない（2026-12-25の利用者判断）。標準の表、graph、絞り込みを隠す処理と置換する処理は持たない。
- 価格推移では標準の絞り込みの直前に置く。標準の絞り込みと標準graphは離さず、blockの高さと余白の分（競合5施設で623px）だけまとめて下がる。取得、絞り込み、人数や差の切替、表、欠損のいずれでもblockの高さを変えず、標準の操作部の位置を動かさない。
- 競合価格では標準の表の直後に、表示幅いっぱいで置き、標準の表を動かさない。表の右の空きには置かない。幅が足りず、施設名が切れてgraphも小さくなるためである（2026-12-25の利用者判断）。標準の表が出るまではblockも出さず、表と同時に出す。
- 一覧は1行1施設とし、選んだ人数の最新の最安値が安い順に並べる。その人数の価格がない施設は最後に置く。列は`1名`から`4名`とし、選んだ人数の列を面で示す。見出しの人数を押すと、並び順とgraphが変わる。既定は`2名`とする。自社は太字とし、価格がない日も行を残す。
- 各欄は価格と、その隣の小さな差で構成する。差の基準は`1日前から`、`7日前から`、`30日前から`、`自社との差`から1つを選び、既定を`7日前から`とする。基準の日は、最新の記録からその日数以上前にある最も新しい記録とし、なければ最も古い記録とする。名前には実際の日を使い、価格推移は`14日前から`、競合価格は`8/5から`の形にする。同じ日になる選択肢は1つにまとめ、比べる日がない場合は`自社との差`だけにする。
- 差は、高くなった場合と自社より高い場合を緑（`#24734B`）、安くなった場合と自社より安い場合を赤（`#B34040`）で示す。変わらない場合は何も出さず、比べられない場合は`−`とする。その価格の部屋タイプと食事、比べた日の価格は、Tooltipと読み上げ名へ置く。一覧のTooltipは、読んでいる行を隠さないよう0.4秒おいて出す。
- 競合の行は、全体をクリックするとgraphのその施設の線だけを濃くし、もう一度押すと戻す。施設名はbuttonとし、hoverとkeyboard focusの間も一時的に濃くする。自社は青の太い線、選んだ施設は濃い灰色、ほかは灰色の線とし、施設ごとの色分けをしない。一覧の施設名の横に同じ線を示し、凡例を兼ねる。
- graphは選んだ人数だけを出し、見出しを`2名の推移`の形にする。横軸は、価格推移が宿泊の何日前、競合価格が価格を記録した日とし、何を表すかをgraphの下に書く。最新の記録が今日のものの場合だけ`今日`と書く。日を選ぶと、その日の施設名、価格、自社との差を安い順にTooltipへ出す。幅が足りる場合は、自社と選んだ施設の名前を線の右端に置く。
- 記録が1日分だけの場合は、graphの場所に`2日分の価格がそろうと、推移を表示します。`とだけ出す。
- `表で見る`は、同じ枠の中でgraphと表を切り替える。表は選んだ人数の全日・全施設の価格を新しい順に持ち、枠の中でscrollする。
- 絞り込みは`部屋タイプ`と`食事`のbuttonの列とし、1回押すだけで切り替える。開いてから選ぶ選択欄は使わない（2026-12-25の利用者判断）。それぞれ`すべて`を先頭に置き、既定とする。部屋タイプは、価格推移では取得の対象にしている5つ、競合価格ではこれに`セミダブル`を加えた6つを、食事は4つを、価格を読む前から並べる。ほかの部屋タイプは、一度見つけたらそのタブで残し、宿泊日を移ってもbuttonの位置を動かさない。絞り込み、人数、差の基準、選んだ施設はpage内で覚え、宿泊日を移っても、2つのタブを行き来しても維持する。標準画面は日付の移動でURLのqueryとhashを落とすため、URLには入れない（2026-12-25に実画面で確認）。選んだ条件がその日やタブにない場合も選択を変えず、一覧に施設を残して価格を`−`とし、graphの場所に`この条件の価格はありません。`と出す。
- 本日分の取得が終わるまで、一覧の価格を淡い棒で埋め、graphは保存済みの日まで描く。保存済みの古い価格を今日の価格に見せない。取得中や更新中を文で知らせない。15秒待っても揃わない場合と取得に失敗した場合だけ、保存済みの最新の価格を出し、`今日の価格を取得できません。時間をおいて再読み込みしてください。`と出す。その日にすでに取った価格がある場合の取り直しは`RAU-UX-177`とする。
- 最新の記録は、どこかの施設に価格がある最後の日とする。提供元の今日の欄がまだ空でも、前日の価格を使う。最新の価格が今日のものでない場合だけ、一覧の見出しを`12/24の価格が安い順`の形にして日付を示す。1日も記録がない場合は`この宿泊日の価格はまだありません。`と出す。
- 標準のタブの内容と同時に出し、同時に外す。宿泊日を移ったときは、標準の内容が入れ替わるまで前の日の表示を残し、その間に保存済みの価格を読んでおく。browserのタブを離れている間は取得だけを止め、blockは残す。日本時間の日付が変わった後は、開き直したときと同じ手順で読み直す。
- 価格推移は89日より先の宿泊日にデータがないため、blockを出さない。過去の宿泊日は、保存済みの価格がある場合だけ出す。
- 表示幅はblockの実効幅で決める。一覧は人数の列をそれぞれ表示幅の17%とし、残りを施設名に使う。1,000pxあれば、20文字までの施設名を省略せずに出せる。一覧が520px未満の場合は価格と差を2段にする。数値は省略せず、長い施設名だけを省略して全文をTooltipへ置く。桁の多い価格で施設名の幅が110pxに満たない場合は、選んだ人数の列だけに差を出す。左に標準calendarがあるため、画面幅1440pxでの実効幅は約1,000pxである。
- 取得API、保存schema、停止条件は変えない。価格推移で1つの宿泊日を開いたときに自動で取得するのは、選んでいる部屋タイプの条件の16scopeだけとし、条件を宿泊日をまたいで保っても取得数を増やさない。

#### Next chart visual / interaction parity (`RAU-UX-165`)

- booking curveは、`販売設定`と`ブッキングカーブ`の両タブで同じ部品を使う。現在を青の太い実線、直近型を`8 5`、季節型を`2 5`の濃さの異なる灰色の破線で示し、現在の線をいちばん手前に描く。面は塗らない。緑と赤は増減だけに使う。凡例も同じ線種で示す。
- booking curveの横軸は、左端に`宿泊の何日前`と書き、日は数字だけを並べる。`ACT`の表示名は`着地`とする。今日と着地を優先し、隣と触れ合う日は省く。省いたLTもTooltipと表から確認できること。縦軸は5段以下の整数とし、総室数の線はその値の位置に置く。今日が2つのLTの間にある場合は、現在の線を今日の値まで延ばす。
- booking curveの操作は1つの面で受ける。mouseは最も近い日を、keyboardは左右の矢印キーで1日ずつ選び、`Home` / `End`で両端へ移る。Tab keyで止まるのは1回だけとする。選んだ日の縦線と現在値の四角を表示し、日付、値、差、調整をTooltipと`aria-valuetext`の両方へ出す。値がない系列は行ごと省き、`稼働率`は`全体`の区分だけに出す。Tooltipはmouseではcursor、keyboardでは選んだ日の右へ間隔を空けて置き、browser viewportの端だけでclampする。SVGの読み上げ名は`aria-label`へ置き、browser native Tooltipを発生させるSVG `title`は持たない。
- 競合価格と価格推移のgraphは同じ部品を使い、booking curveと同じ操作の面、縦線、Tooltip、読み上げ名の作り方に揃える。Tooltipはbrowser viewportの端だけでclampし、browser native Tooltipを発生させるSVG `title`は持たない。縦軸は0から始めず、価格の範囲を切りのよい金額で5段以下に区切る。
- 価格のgraphの横の位置は実際の日数に比例させ、mouseは最も近い日を選ぶ。日の間隔が不揃いでも、隣の日の値を出さない。
- booking curveと価格のgraphでは、前後に値がない点は線分を持たないため、系列色の四角で必ず描く。booking curveでは、調整した日と今日も現在の線の上に四角で示す。価格では、記録した日が12日以下の場合にすべての点を、それより多い場合に自社の最新の点を四角で示す。線でつながるほかの点には常時markerを置かない。
- 3グラフともmouseだけに依存せず、keyboardで日を選べること、読み上げ名、全値の表を維持する。表示変更を理由に取得対象、API、保存schema、差分補充、retention、Revenue Assistant writeを変更しない。

#### Next rank marker visual / interaction parity (`RAU-UX-168`)

- room scopeのrank変更は、current curve上へ白い縁取りの四角markerとして置く。幅の広いgraphでは、その左上に`12→11 上げ`と書く。重なる場合は新しい調整の名前を残し、古い調整はTooltipと表で確認する。縦破線、菱形、独立したrank凡例は置かない。
- Tooltipは、選んだ日に最も近い調整を`調整 12→11 上げ`の形で追記する。調整日が選んだ日と異なる場合は`宿泊29日前`を、確認できる場合は変更者を、かっこ内に添える。
- Tooltipの位置は`RAU-UX-166` / `RAU-UX-167`の補正を維持し、mouse cursorまたはkeyboardで選んだ位置の右8pxを基準にbrowser viewportだけでclampする。
- `reflector_name`は個人名になり得るため、確認済みroom eventのoptional stringだけをtrimしてpage-memory modelへ渡し、通常LT / marker Tooltipと同内容のaria labelへ`変更者`として表示する。欠損、空文字、string以外では変更者行を出さない。response、正規化event、変更者をIndexedDB、localStorage、sessionStorage、console、diagnostics、docsへ保存せず、`RAU-RR-66`のrank-learning parser / schema / field allowlistにも追加しない。折りたたみ履歴表の列、欠損markerの非推測、room ID完全一致、取得・API・retention・Revenue Assistant write 0の契約は変更しない。

### Monthly Progress Screen (`RAU-UX-175`)

Nextの月次実績画面（`/monthly-progress/YYYY-MM`）は、2026-12-25の利用者判断により、Classicの配置を基準にせず次の形にする。目的は、先の月が前年より進んでいるか遅れているか、その差が広がっているか縮まっているかを、最初の画面で読めるようにすることである。標準画面は、表示中の月の実績、目標、着地予測、前年比と、今年と前年の積み上がり（`予約日基準`）をすでに出しているため、同じgraphは作らない。

- 表示中の月から4か月先までの5か月を列に並べた表`5か月の予約状況`を1つだけ置く。置き場所は、標準の実績のcardと標準のgraphの間とする。標準のgraphと日別の表を隠す処理、移動する処理、置換する処理は持たない。
- 行は`販売客室数（室）`、`直近7日の増加（室）`、`平均客室単価（円）`、`売上（万円）`とし、月ごとに`今年`、`前年同時期との差`、`前年比`を並べる。言葉は標準画面に合わせる。差は増加を緑（`#24734B`）、減少を赤（`#B34040`）で示し、0と欠損には色を付けない。
- 標準のデータは毎朝更新され、更新日の予約は普段の1日の1割ほどしか入っていない（2026-08-12から12-25までの8回の記録で、読んだ時刻によらず`-18%`から`10%`）。当日どうしを比べると前年だけがほぼ1日分多くなるため、どちらの年も前日までの予約で比べ、見出しの行に`12/24まで`と出し、理由をTooltipへ置く。`今年`は標準のcardと同じ最新の合計とする。`前年同時期`は、responseが前日の日付に対応付けた`last_year_sum`とする。標準の表とcardの`前年同時期`は当日までを数えるため、こちらとは1日分違う（2026-12-25に実画面で確認）。`前々年`と`3年前`は、1年前と2年前の宿泊月のresponseにある`last_year_sum`を、月末までの日数が同じ日どうしで比べる。終わった月は月末の値で比べる。
- `直近7日の増加`は、前日までの7日間に増えた販売客室数とし、7日前の記録がない月は`−`とする。`平均客室単価`は売上を販売客室数で割った値とする。比べる値が0以下の場合と、今年の値が負の場合は、`前年比`を`−`とする。
- 月の名前のすぐ下に、前年同時期との差の過去90日の動きを、月ごとに並べたgraphで示す。縦軸は5か月で共通とし、0の線に`前年と同じ`と書く。線は1本とし、0の線との間を淡く塗り、最新の日を四角で示す。目盛りは切りのよい間隔とし、名前が重ならない範囲で細かくする。予約の記録がまだ始まっていない月は、値を`−`とし、graphの場所に`1/2から出ます`の形で出始める日を書く。
- graphに出す項目は、`販売客室数`、`平均客室単価`、`売上`の行を押して選ぶ。行全体を押せ、選んだ行を面で示す。項目の名前はbuttonとし、keyboardでも選べる。既定は`販売客室数`とし、選択はpage内で覚える。どちらかの年が10室に満たない日の単価は、1件の予約で大きく動くため、graphに出さない。
- graphの操作は1つの面で受け、`RAU-UX-165`と同じ部品を使う。選んだ日の`今年`、`前年同時期`、差を、Tooltipと`aria-valuetext`の両方へ出す。
- 宿泊月の名前は、その月の標準画面を開くlinkとする。表示中の月だけは文字で示す。
- 見出しの横の`比べる年`で、`前年`、`前々年`、`3年前`から1つを選ぶ。選ぶと、差、比、graph、見出しの言葉を同時に切り替える。選択は施設ごとに、既存のlocalStorageのkey `revenue-assistant:next:monthly-progress:v1:<facilityId>:compare-years-ago`へ覚える。以前の指標の選択（同じ接頭辞の`secondary-metric`）は読まず、消さない。
- 取得前から表の行とgraphの高さを確保し、値だけを淡い棒で埋める。値は届いた月から順に出し、graphは5か月がそろってから描く。取得、切替、月の移動、欠損のいずれでもblockの高さを変えない。
- 取得中や更新中を文で知らせない。取得できない月がある場合と、15秒待っても揃わない場合だけ、見出しの行の右に`取得できない月があります。時間をおいて再読み込みしてください。`と出し、欠損を`−`にする。表示中の施設を確認できない場合は値を消し、`表示中の施設を確認できません。再読み込みしてください。`と出す。
- 標準のgraphのtabがDOMへ加わった時点で、browserが描画する前にblockを置く。標準の画面で月を移ったときは、同じ施設で読み込み済みの月の値をそのまま出し、足りない月だけを待つ。browserのタブを離れている間は取得だけを止め、blockは残す。日本時間の日付が変わった後と、表示中の施設が変わった後は、最初から読み直す。
- 表示幅はblockの実効幅で決める。画面幅1440pxで約1,390px、1864pxで約1,820pxである。`前年同時期との差`が入らない幅では`前年との差`と書く。表の最小幅は約1,130pxとし、それより狭い画面では項目の名前の列を残して表の中で横にscrollする。数値は省略しない。
- 取得API、保存schema、取得数の上限、停止条件は変えない（`月次実績画面の取得と保存の契約`）。画面からRevenue Assistantへ書き込まない。

### Candidate: Room-Type Booking Curve

- 対象は analyze 日付ページの `販売設定` タブ内にある各室タイプカードとする
- 実装はフェーズ分割とし、初期実装では `室数` グラフだけを扱う
- 2026-04-18 時点で、Phase 1 の booking curve は `/api/v4/booking_curve` の LT 実系列へ接続済みであり、最上段の全体 block、各室タイプ card の開閉 UI、custom SVG、hover tooltip、capacity 基準 y 軸、rank marker overlay を含めて運用可能な状態とする

#### Phase 1

- 最上段の全体サマリー直下に、ホテル全体の booking curve を常時展開で表示する
- 全体 block の標準表示は `全体` と `個人` の 2 panel とし、`個人 / 団体` toggle で second panel を `団体` に切り替えられる構成を正とする
- 各室タイプカードへ、同じ室タイプの booking curve を 1 枚ずつ表示する
- 各室タイプカードの booking curve は、カードごとに独立して開閉できるようにする
- 各室タイプカードの開閉トリガーは、そのカード自身の block 内に置く
- booking curve の見出しは対象を含めて表示し、`ブッキングカーブ（全体）`、`ブッキングカーブ（シングル）` のように判別できる形を正とする
- 各室タイプカードの標準表示は `全体` と `個人` の 2 panel とし、`個人 / 団体` toggle で second panel を `団体` に切り替えられる構成を正とする
- `団体` 系列は常時3枚目の panel として表示せず、必要なときだけ `個人` panel の代わりに表示する
- rank 変更履歴 marker は、Phase 1 では各室タイプ card の booking curve にだけ重ねる。最上段の全体 block へは載せない
- baseline は初期実装では入れない
- 生データ保存は日次のまま維持し、圧縮するのは表示だけとする
- 初期表示は、全体 block は `開いた状態`、各室タイプ card は `閉じた状態` を既定とする
- 利用の流れは、最初にサマリーで調整対象を絞り込み、その後に必要な室タイプだけ booking curve を開いて確認してから調整する運用を前提とする
- Next販売設定の初期読込はhotel scopeを先に表示し、確認済みroom scopeのcurrent readを並列投入する。初期room batchは完了後にcurveとUIを1回更新し、後続source保存通知は250ms内でscope別にまとめる。後続refreshではdirty scopeだけcurve modelを再構築し、room更新時は全体curveと無関係roomのDOMを再利用して、全体summary / rank overviewとdirty roomだけを更新する。途中でroute、tab、facility、stay dateが変わった場合は旧batchを破棄し、待ち状態を次contextへ残さない
- `0日前` とは別に `ACT` を独立した tick として扱う。値が存在しない stay_date では `ACT` は空でよい
- LT 圧縮は bucket 集約とし、各 bucket の代表値は平均ではなく `bucket の最後の日` の値を使う
- 仕様上の LT tick は次を正とする
  - `ACT`
  - `0-14日`: 1日単位
  - `15-30日`: 2日単位の bucket 終端 `16, 18, 20, 22, 24, 26, 28, 30`
  - `31-60日`: 5日単位の bucket 終端 `35, 40, 45, 50, 55, 60`
  - `61-90日`: 10日単位の bucket 終端 `70, 80, 90`
  - `91-180日`: 15日単位の bucket 終端 `105, 120, 135, 150, 165, 180`
  - `181-360日`: 30日単位の bucket 終端 `210, 240, 270, 300, 330, 360`
- 実画面の横軸ラベルは、上記の LT tick 全体から一部だけを間引いて 1 行で表示する
- 2026-04-17 時点の優先表示ラベルは `ACT, 3, 7, 14, 21, 30, 45, 60, 90, 120, 150, 180, 270, 360` を正とする
- 実画面での左右の向きは、既存のレベニューアシスタントの booking curve 表示に合わせる
- 当日を含む未着地 stay_date では、最新 ASOF 値を `ACT` まで延ばさず、観測 LT の位置で線を打ち切る
- y 軸メモリは小数点を使わず、固定本数の整数メモリになるよう上限値を丸める。実容量の満室ラインは別の補助線として描画する
- rank 変更履歴 marker は、各 panel の線の上に小さな丸で重ねる
- rank 変更履歴 marker の x 座標は、反映日時を宿泊日から引いた LT 日数を圧縮済み LT 軸へ補間して置く
- rank 変更履歴 marker の y 座標は、同日の `booking_curve` 値を panel ごとに解決して使う
- tooltip は point 詳細と rank 変更履歴を 1 つにまとめ、line hover 側でも同じ区間の rank marker 情報を拾えるようにする。point 側の `何日前 / 室数 / 稼働率 / 上限` に加えて、rank marker では `ランク A→B / 反映日 / 反映者` を追記する
- tooltip は point または marker の hover / focus 中だけ表示し、カーソルまたはフォーカスが外れたら非表示にする
- tooltip、chart、Next補助root内だけのDOM変化は、全runtimeのroute / host再検査を起動しない。標準UI側でtab、native card、calendar、mount境界が追加・削除・更新された場合は従来どおり再同期し、Next rootの重複防止とcleanupを維持する
- 同じ部屋タイプで同じ日に複数回 rank 変更がある場合、Phase 1 ではその日の最後の 1 件だけを marker として表示する
- `/api/v4/booking_curve` の raw source は `stayDate`、`asOfDate`、`fetchedAt`、scope、roomGroupId、endpoint、query、schema を key 情報として IndexedDB に保存する
- raw source は、response に含まれる rooms、sales、ADR を後続の reference curve、rank response、単価予測、売上予測で再利用できる保存契約にする。`RAU-RR-02` では、完全な response 全文ではなく、RAU が扱う rooms / sales / ADR fields を `compactBookingCurveResponse()` で保持する方針にした
- `booking_curve_raw_source:v2` は、`all`、`transient`、`group` の rooms fields、sales fields、確認済みの ADR fields と、将来 response に含まれる可能性がある過去年 ADR optional fields を保持する。既存 `booking_curve_raw_source:v1` record は同じ IndexedDB に残るが、v2 の cache key では読まれず、次回取得で v2 record が作られる
- 既存の short-lived cache は画面応答のために維持するが、`0日前` と `ACT` の分離や future reference curve の再計算に使う正本は raw source IndexedDB とする
- `/api/v4/booking_curve` response 全体を localStorage に永続保存する旧 persistent cache は、新規書き込みを行わない。理由は、同じ raw source を IndexedDB に保存済みであり、localStorage 側は画面応答用の短期 memory cache と役割が重複するうえ、施設単位で数十件保存すると localStorage の容量上限に達するためである
- 既存の localStorage booking curve key は、`revenue-assistant:group-room-count:v4:<facilityCacheKey>:booking-curve:` の facility prefix に限定して削除してよい。localStorage 全体、競合価格 IndexedDB、booking curve raw source IndexedDB、derived reference curve IndexedDB は削除対象にしない

#### Phase 1 Verification Notes

- 室タイプ別とホテル全体の `全体 / 個人` 系列は、選択中 analyze 日付を `stay_date` として扱い、current 値は `batch-date` 以前の最新非 null を使う
- 当日 stay_date では `ACT` を空表示にし、未来 stay_date では観測 LT より先を空表示にする
- GUI verify では `dist/*.user.js` の build 完了だけでなく、Tampermonkey 側の userscript 再読込も済ませた状態を正とする
- rank marker は card panel 上で小さな丸として視認でき、tooltip では `ランク A→B / 反映日 / 反映者` を確認できることを Phase 1 の受け入れ条件とする

#### Phase 2

- BCL の `直近型カーブ` と `季節型カーブ` に相当する rooms-only reference curve を、描画用の別系列として重ねる
- reference curve は、Phase 1 の `全体` panel と `個人 / 団体` toggle 対象 panel の実系列と同じ LT 軸に揃える
- 最上段のホテル全体 block と、各室タイプ card の両方を対象にする
- first wave では Revenue Assistant の booking curve 系データだけを使い、PMS データ、人数実績、外部 RMS の保存データを前提にしない
- BCL Python 実装を直接呼び出さず、BCL repo の算出ロジックを TypeScript の純粋関数として RAU 向けに再実装する
- reference curve の core logic、input、output、diagnostics、将来の予測モデル、将来の予測評価の契約は `docs/spec_002_curve_core.md` を正本とする
- baseline 用の履歴系列と室タイプ別 derived reference curve を複数保持するため、Phase 2 では derived reference curve の保存先を `IndexedDB` とする

#### Phase 2 Pending Decisions

- 2026-04-24 時点の主線では、baseline は `全体 block のみ` ではなく、室タイプ別のレート調整に使えることを主目的として扱う
- 最初の slice では、Phase 1 の `全体` panel、`個人 / 団体` toggle 対象 panel、rank marker overlay、tooltip close、`ACT` 空表示を崩さないことを優先する
- 既存の小さい日次 cache 全体を無条件に `IndexedDB` へ移すことは Phase 2 の必須条件にしない。ただし、BCL 由来の reference curve は比較対象 stay_date が増えるため、表示用に圧縮した derived reference curve を `IndexedDB` へ保存する
- Phase 2 の最初の受け入れ条件は、baseline 追加後も current-ui supplement portal、overall summary、rank overview、room-group table が維持され、不要 warning を増やさないこととする

### Candidate: Rooms-only Forecast Curves for Rate Adjustment

目的:

- 部屋タイプ別のレート調整時に、現在の booking curve が `直近型` の基準より速いのか遅いのか、また `季節型` の基準より速いのか遅いのかを同じ画面で判断できるようにする。
- 利用者が、室タイプごとの販売室数、ランク変更履歴、現在の booking curve、reference curve を 1 画面で比較できるようにし、レート調整前の判断コストを下げる。

first wave の対象:

- 指標は rooms のみとする。
- ホテル全体と室タイプ別 card を対象にする。
- `直近型カーブ` は、Revenue Assistant の booking curve 系データから、BCL の `recent90w` 相当の考え方で作る直近傾向の reference curve とする。
- `季節型カーブ` は、Revenue Assistant の booking curve 系データから、BCL の seasonal component 相当の考え方で作る前年・2 年前同月同曜日の reference curve とする。
- どちらも BCL の算出ロジックを参照するが、BCL の Python 実装、PMS データ、外部 DB、学習済みパラメータを RAU first wave の必須入力にしない。
- 算出ロジックの詳細は `docs/spec_002_curve_core.md` を正本とし、この仕様では Analyze 画面への接続、表示、取得タイミング、cache 連携だけを扱う。

first wave の非目標:

- 人数 forecast
- 宿泊売上 forecast
- Revenue Assistant 外の DB を必須にすること
- `revenue-assistant-rms` との同期を前提にすること
- 自動レート変更
- BCL の評価ロジックや学習済みパラメータを userscript へ直接移植すること

実装前に確認する論点:

1. request 数と表示密度を増やしても、画面内遷移、タブ切替、フォーカス復帰で安定して動くか。
2. reference curve を室タイプ card まで出した時点で、derived reference curve を IndexedDB に保存する範囲をどこまでにするか。
3. Revenue Assistant の `/api/v4/booking_curve` だけで、BCL seasonal component に必要な final rooms を安定して解決できるか。

2026-04-24 時点で確認済みのこと:

- `/api/v4/booking_curve` は、ホテル全体と室タイプ別の両方で、対象 `stay_date` 以外の比較対象日付を取得できる。
- `rm_room_group_id` を指定した場合も、ホテル全体と同じ top-level key、point key、rooms 系列 key が返る。
- 確認時点の 6 室タイプすべてで、同じ response shape が返った。
- 今日、1 日後、7 日後、30 日後、前年同日に相当する date 指定で 200 応答を確認した。

BCL-tuned first wave の定義:

- 2026-04-24 に実装した `直近 7 泊日中央値` と `last_year_room_sum` 優先の reference curve は、UI shell 用の仮ロジックとして扱う。今後の仕様ターゲットにはしない。
- reference curve 算出では、Revenue Assistant の `/api/v4/booking_curve` response 群を canonical input へ変換し、`docs/spec_002_curve_core.md` の core logic へ渡す。
- `直近型カーブ` は `docs/spec_002_curve_core.md` の `recent_weighted_90` を使う。
- `季節型カーブ` は `docs/spec_002_curve_core.md` の `seasonal_component` を使う。
- core logic の結果に含まれる `rooms=null`、`missingReason`、`warnings` は、Analyze 画面で空表示、取得不可状態、または tooltip/status 表示に使う。
- 描画する rooms 系列は、常時表示の `全体` panel と、`個人 / 団体` toggle で切り替える second panel で構成する。
- `個人 / 団体` toggle の既定は `個人` とする。`団体` 選択時は、current、`直近型カーブ`、`季節型カーブ`、rank marker tooltip の対象 segment を `group` に切り替える。`全体` panel は常時表示のまま維持する。
- `個人 / 団体` toggle 状態は、初期実装では画面内 memory に保持する。Revenue Assistant 側の再描画や本 userscript の再同期では維持するが、ページ再読み込みや別タブをまたぐ永続化は必須要件にしない。
- `RAU-AF-11` 以降、`個人 / 団体` toggle の切り替え直後は、保持済みの最新 `SalesSettingPreparedData` と rank status snapshot から Analyze 側の booking curve 表示を即時再描画し、その後に通常の calendar sync を強制実行する。これにより、切り替え直後から通常再同期完了までの間に、全体 panel または室タイプ別 panel が空表示のまま残らないようにする。
- Analyzeの日付URLを直接開いた場合とF5で再読み込みした場合も、標準の販売設定 / booking curve surfaceが遅れて描画された時点でNext runtimeを再同期する。`load`、`pageshow`、標準DOM mutationのいずれから再同期してもNext rootは各surfaceに1件だけとし、SPA内遷移を経由しないことを未描画理由にしない。再同期自体はbooking curveのrequest対象、due判定、session上限、Revenue Assistant write境界を広げない。
- reference curve の表示範囲は、current の booking curve と同じ LT 軸に揃える。標準の横軸は `0〜360日前` と `ACT` を対象にし、表示ラベルは既存の間引きルールを使う。
- request 数が問題になる場合でも、仕様上の目標表示範囲は `0〜360日前` と `ACT` のままとする。短期の性能対策で一時的に取得範囲を狭める場合は、取得中、未取得、算出不能を区別して表示する。
- 初期表示では `現在 / 直近型 / 季節型` を比較できる状態にする。ただし表示密度が上がるため、`直近型カーブ` と `季節型カーブ` は個別に表示切替できるようにする。
- 室タイプ別 reference curve の追加取得は、初期画面表示時に全室タイプ分を一括で先読みしない。各室タイプ card が開かれたときに、その card に必要な比較対象日付だけを取得する。
- 必要な履歴 stay_date が不足する場合、旧仮ロジックへ暗黙 fallback しない。該当 reference curve は空表示または取得不可状態として扱い、tooltip または status 表示で不足理由を確認できるようにする。
- `0日前` と `ACT` は、current と reference curve の両方で別 tick として扱う。`0日前` は宿泊日当日時点の観測値、`ACT` は宿泊日後に確定した最終実績を指す。
- Revenue Assistant API が過去 stay_date の `0日前` 値を実績確定後の値で上書きして返す場合、raw source 保存開始前の過去日程については本当の `0日前` と `ACT` を後から分離できない。この制約は仕様上の欠損として扱い、推測で補完しない。
- `直近型カーブ` と `季節型カーブ` の `ACT` がどの入力値から作られているかを diagnostics または調査ログで確認できるようにする。`0日前` と `ACT` が同じ値から作られているなら、`0日前` から `ACT` への線は平坦になるはずである。値が下がる、または不自然に跳ねる場合は、算出ロジック、入力 source の混在、segment 解決、API response の上書き仕様を調査対象にする。
- reference curve の `0日前` は、core logic と IndexedDB の derived reference curve cache へ表示専用の推測値を保存しない。Nextの`直近型`表示では、trusted exact aggregateとACTの対象stay date集合が一致する場合だけexactを採用し、集合が異なる場合は母集団を混ぜず`1日前`とACTの中間を整数へ丸めた表示専用補間へ切り替える。`季節型`は分離保存したlandingをfinal roomsとしてcoreへ渡し、coreの比率1.0である`0日前`とACTを同じfinal rooms推定値に揃える。表示専用補間はreferenceだけに限定し、tooltip、全値表、aria labelで補間と分かるようにする。
- currentの欠けた`0日前`は、`1日前`、reference、ACTのいずれからも表示補間しない。referenceの表示専用補間は、比較線を実観測と誤読させず連続して読めるようにする表示モデルであり、宿泊日当日の観測証拠には使わない。

同曜日補助線:

- `直近同曜日カーブ` は、`直近型カーブ` の平均線が実在した近い宿泊日の動きと大きくずれていないかを確認する補助線とする。
- 初期候補は target stay_date の前後2週、つまり `-14日`、`-7日`、`+7日`、`+14日` の同曜日 stay_date とする。
- 既定表示は OFF とし、利用者が必要なときだけ toggle で表示する。
- `直近同曜日カーブ` は主判断線ではないため、現在線や reference curve より目立たない薄いグレーの細い破線を既定とする。
- `直近型カーブ` と `季節型カーブ` は、同曜日補助線より優先度の高い reference curve として扱い、同曜日補助線より少し太く、必要に応じて透過を使う。
- 凡例上は同曜日補助線をまとめて `同曜日` として扱い、hover 時に対象 stay_date と `-14日`、`-7日`、`+7日`、`+14日` の区別を確認できるようにする。
- `直近同曜日カーブ` は既定 OFF とし、OFF の間は追加の `/api/v4/booking_curve` 取得を行わない。toggle ON のときだけ、ホテル全体 block と開いている室タイプ card に必要な同曜日 stay_date を取得する。
- `直近同曜日カーブ` の取得は raw source IndexedDB と既存 request cache を経由し、不足分だけ API から補う。ON にした直後の表示では、取得済みの線から順に描画し、取得できない stay_date は空表示として扱う。

## Next Booking Curve Bootstrap / Daily Delta

このsectionはClassicの全件warm cacheを延命するものではなく、Nextでcurrent、直近型reference、季節型reference、Top calendarの補助表示に必要なrooms-only sourceを保存済みデータから差分補充する独立契約である。Classicの同曜日 / 全room reference一括queueは移植せず、季節型はAnalyzeで実際に表示するscopeだけを遅延取得する。取得開始の速度は旧実運用範囲を使えるが、対象source、session上限、差分判定、停止条件はNextのbounded contractを正とする。

### 取得対象と優先順

- 取得を開始できるのは、可視なcalendarまたは`/analyze/YYYY-MM-DD`、document visible、現在の`as_of_date`、`/api/v2/yad/info`とvisible headerのfacility label一致、`current_settings`で確認できたroom groupが揃う場合だけとする。
- 初回bootstrapは、表示中stay dateのホテル全体と全room groupのcurrent source、およびホテル全体の直近型reference coreが各lead-time目盛りに必要とするsourceを対象にする。現在の360〜0日前目盛りでは`as_of_date - 90日`から最大`as_of_date + 360日`のうちcoreが返すtarget weekdayだけであり、任意の連続日prefetchではない。同じsourceは1 taskへdedupeする。
- Top backgroundのcurrentは、日付ごとにhotel / roomを揃える順ではなく、可視stay dateのhotel currentを全日分先に開始し、その後にroom group currentへ進む。この順序は未保存か、保存済みで本日分だけ不足しているかより優先し、未保存のroom sourceが多くてもhotel currentがsession上限から漏れないようにする。青い団体cueはhotel sourceだけで描画できるため、room currentを待たせない。referenceは従来どおり全currentの後ろとする。
- 標準calendarの月送りで可視stay date fingerprintが変わった場合は、最新の可視範囲のhotel currentだけを`visible-current`のfinite foregroundへ入れる。1 contextの候補は有効な可視stay dateごとに最大1件で、Top bootstrap 800 / daily 200 counterを消費しない。room group current、recent / seasonal reference、画面外stay dateは追加せず、保存済みsourceを先に読み、due / Classic seed / Next store / pending dedupe後の不足分だけを取得する。
- 標準の料金ランク一括反映dialogで選んだ部屋グループ / 月のcurrent source、または選択中Analyze stay dateのcurrent sourceを`critical-current`として最優先にする。表示中stay dateの残りの確認済みroom group currentは`visible-current`とし、当日`as_of_date`と一致するrecordを優先する。
- Analyzeのホテル全体referenceは`visible-reference`として全currentの後ろ、backgroundの前へ置く。room group referenceは利用者がその部屋を選んだときだけ`selected-reference`として不足分を追加し、未選択room分を初期queueへ入れない。直近型はcoreが必要とする同曜日source、季節型は前年同月と2年前同月のtarget weekdayだけを対象とし、全部屋タイプ分を初回bootstrapで一括取得しない。
- 独立した`-14日 / -7日 / +7日 / +14日`同曜日補助線、表示中scope以外の季節型reference、表示範囲外の週 / 月 / 隣接日prefetchは対象外とする。直近型coreがtarget weekdayと同じsourceを選ぶ既存算出意味は維持するが、別の同曜日線や別queueは作らない。
- current lineは選択日のcurrent sourceが保存できた時点で先に描画し、直近型referenceはsource coverageの増加に合わせて段階更新する。reference完了をcurrent描画のbarrierにしない。

### 初回bootstrapと日々の差分

- Next storeと互換Classic sourceの両方に有効sourceがない施設ではbootstrap modeとする。必要sourceに対する有効source coverageが80%未満の間は、最大800 request / sessionで止め、未完了分を保存済みsourceから次の可視sessionで再開する。したがってbootstrapは初回の1 sessionだけとは限らない。
- 有効source coverageが80%以上に達した後はdaily delta modeとし、新しく表示範囲へ入ったstay date、未保存source、前回取得後にcurrent tailが新しく観測可能になったsource、または直近型で次のlead-time目盛りが観測可能になったsourceだけを最大200 request / sessionで補う。APIがcumulative responseだけを返す場合もrequest自体を部分responseへ変えたとはみなさない。local mergeでは、既存recordにない有効日付をtailと内部欠損のどちらにも追加できるが、日付自体の欠落だけを理由に新しいrequestやdue taskを増やさない。前回source as-ofよりpoint終端が遅れていた場合も、次のresponseでその遅延tailを取り込む。
- current lineの観測可能なlead-time pointが、同一segmentのfinite観測に挟まれた保存済み`this_year_room_sum: null`を選ぶ場合だけ、表示上の内部欠損として限定補修できる。どの表示pointにも選ばれないraw内部`null`はrequestを増やさない。Analyzeは選択中stay date / scope、Topは標準calendarの現在可視範囲に含まれるcurrent sourceだけを対象とし、同じfacility x source x as-ofはruntime session中最大1回、既存read-only `GET /api/v4/booking_curve`へ再照会する。Topの補修は通常の未保存 / tail due taskを先にし、bootstrap 800 / daily delta 200の残枠だけを使う。Analyzeは既存finite foregroundへ入れるが、開始間隔、concurrency、stop guardを迂回しない。末尾の`null`、未保存日、future observation、`0日前`の推測復元、`ACT`、recent / seasonal referenceは補修dueにしない。再照会後もfinite値が得られなければ欠損表示を残し、同じsessionではretryしない。
- Topのbackground計画は、保存済みcurveを読み込まず、IndexedDBのrecord keyに含まれるsource key、stay date、as-of、schemaだけで未保存・tail不足・landing有無を判定する。landingはsource as-ofがstay dateより後のrecordにだけ存在するため、keyから判定してもrecord本体の`landing`と一致する。内部欠損の確認に必要な本体読込は、当日as-ofのcurrent sourceだけを、通常due taskをqueueした後に32件ずつ行い、1回の同期処理で全件を検査しない。
- 保存済みpointには取得後の日数による期限を設けない。後続responseが同じ`booking_curve[].date`へ異なるfinite roomsを返しても、先に保存したfinite値を置き換えない。通常差分では未保存日を追加でき、限定補修では同じ日・同じsegmentのmissing / `null`をfinite値へ埋める場合だけ許可する。宿泊日後に初めて返ったstay-date pointを`0日前`へ戻さない。
- current taskは、future / 当日stay dateなら現在の`as_of_date`までのtailが未観測の場合にdueとする。past stay dateは、分離したlandingを1回保存できた時点で完了し、その後は年齢を理由に再取得しない。
- 直近型reference taskは、そのsourceが新しいlead-time目盛りへ到達した場合、またはpast stay dateのlandingが未保存の場合だけdueとする。季節型のpast stay dateはlandingを保存できた時点で完了とし、同じsourceを年齢だけで再取得しない。固定7〜13日refreshや14日expiryを設けず、まだ必要な目盛りが増えていないfuture sourceを毎日再取得しない。
- Topの増減と団体室数のcurrent根拠は当日`as_of_date`まで揃ったsourceだけをreadyとする。過去prefixは破棄せず差分補充の起点として保持するが、本日のtailに見せない。直近型referenceは必要な観測点が保存済みならsource取得日の古さにかかわらず再利用できる。

### Classic保存済みsourceのread-through

- Next storeに同じsource keyの有効recordがない場合だけ、Classic IndexedDB `revenue-assistant-booking-curve-sources` / `booking-curve-raw-sources`の`facility-asof` indexをreadonlyで確認する。確認はrecord keyだけで行い、対象施設の新しいkeyから最大4,096件に限定する。本体を読むのは、今回taskと一致する最新as-ofのrecordだけとし、使えない場合だけ同じsourceの1つ前のas-ofを読む。本体は1件約0.3MBあり、以前の全件読込ではメモリが約430MB増えて画面が数秒止まったため、4件ずつ取り出し、seedに必要な値だけを残す（2026-12-25に実画面で確認）。database作成、version upgrade、全件materialize、Classic recordの更新・削除を行わない。
- 採用できるのは`booking_curve_raw_source:v2`で、facility、stay date、scope、room group、endpoint、query、現在以前のas-of、cache keyが今回taskと一致する最新recordだけとする。sales、ADR、過去年値、未確認fieldはNext seedへ持ち込まず、`max_room_count`と`all` / `transient` / `group`の`this_year_room_sum`だけへ再compactする。不一致、破損、上限外はseedにせず、通常の不足sourceとして扱う。
- Classic seedは一括copyせず、現在runtimeのcoverage判定と表示でmemory再利用する。当日分まで揃っていれば同じsourceのGETを省略する。後日tailまたは新しいreference tickが必要になったsourceだけAPIから取得し、Classic prefixを保持したNext recordとして既存storeへ保存する。保存前に行う既存recordの再読込が失敗した場合は、未保存とみなさずstorage errorとして扱い、保存と旧recordの整理を行わない。Next recordが存在するsourceではClassicを混ぜず、Nextを優先する。
- 宿泊日後に初めて取得されたClassic seedは、response内のstay-date pointを真の`0日前`とみなさない。stay-date pointを除いた過去prefixと、宿泊後に確認できたlandingだけを分離して使う。

### `0日前`と`ACT`の分離

- `0日前`は宿泊日当日までに保存できたpointだけを使う。宿泊日後に初めてsourceを取得した場合、そのresponse内のstay date pointを過去の`0日前`として採用しない。
- `ACT`は宿泊日後の初回観測時に、`all` / `transient` / `group`の着地roomsを`landing`としてbooking curve pointとは別に保存し、この着地証拠だけから表示する。保存済み`0日前`をlandingで上書きせず、同じ数値でも別概念として維持する。
- bootstrap時点ですでにpastのstay dateは、LT 1以上の履歴pointと着地を利用できるが、真のcurrent `0日前`を復元できない場合はcurrentを欠損にする。着地値をcurrent `0日前`へ複製せず、`1日前`とACTから作った値をcurrentの表示またはcore inputへ入れない。
- 直近型referenceの`0日前`は、宿泊日当日に保存したexact pointの対象stay date集合がACTのlanding集合と一致する場合だけexact aggregateを使う。集合が異なる場合はexactまたは同じ不揃いなsourceから作られたcore値を採用せず、`1日前`とACTの表示専用補間へ切り替える。ACTは引き続きlandingだけから集計し、直近型coreが比較する同曜日集合以外を混ぜない。
- 季節型referenceは、前年同月と2年前同月のtarget weekdayに属するlandingをfinal rooms証拠としてcoreへ渡し、各LTの比率とfinal rooms推定値を作る。`0日前`は比率1.0、ACTは同じfinal rooms推定値とし、別母集団のexact aggregateで`0日前`だけを上書きしない。表示専用補間は保存せず、使用時は補間表示を明示する。

### 負荷、停止、再開

- Analyzeの施設contextと部屋scopeは、表示を担うdata sourceが確認・取得する。Top用のcontext取得（`/api/v2/yad/info`と`current_settings`）をAnalyzeで重ねて行わない。
- `/api/v4/booking_curve`のTop自動backgroundはrequest開始間隔50ms以上、同時実行数20以下とする。AnalyzeとTopの明示操作に必要なfinite foreground taskは35ms以上、同時実行数20以下とする。Revenue Assistant本体の標準requestはこのcountへ含めない。総request数はClassic seed、Next store、due判定、Top session上限で先に抑える。
- foreground profileは、Analyzeの有限due taskと標準月送り後の可視hotel currentに限定する。foreground queueが空になった時点でbackgroundの50ms / 20へ戻す。429またはabort response前に開始済みとなる件数は最大20まで増え得るため、planned / started / aborted、最大同時数、HTTP / stop分類をprofile別に測る。rollbackは月送りの可視hotel foreground admissionを外してbackground-onlyへ戻せ、storage migrationや削除を行わない。
- coverage 80%未満のTop bounded bootstrapは最大800 request / session、coverage 80%以上のTop daily deltaは最大200 request / sessionとする。Topの内部欠損補修はこの同じcounterの残枠だけを使い、通常due taskより後に置く。Analyze foregroundと月送り後の可視hotel currentはこのcounterを消費せず、pure plannerが生成するfinite due taskだけを開始する。月送りforegroundはroom group / reference / 画面外日を含めず、次のvisible-range context変更で古いqueued / in-flightをabortする。選択中currentはqueued taskだけをqueue先頭へ上げるが、active request、各profileの同時実行数、開始間隔を迂回しない。
- HTTP 401はログイン確認、403は権限 / 施設確認、429はrate limitとしてqueueを即停止する。同一run内の自動retryは行わない。標準calendarの月送りでforeground計画が中断または停止した場合、同じ処理からbackgroundを開始しない。その他のrequest / validation / storage errorは記録して次taskへ進められるが、連続3 errorで停止する。
- document hidden、calendar / Analyze以外へのroute変更、facility label不一致、facility / as-of変更、runtime停止では未完了requestをabortし、次の安全な可視contextで保存済みsourceから再計画する。施設名とas-ofは要素の差し替えだけでなく文字だけの変更も検知する。非同期の計画は保存済みsourceの読込後にもcontextを再確認し、別施設のsource keyを持つrecordは作成しない。
- fixtureではwriterとnetwork acquisitionを完全に無効化する。

### Next専用保存契約

- 保存先はNext専用IndexedDB `revenue-assistant-next-booking-curve-sources`、store `booking-curve-sources`、version 1とし、Classic `revenue-assistant-booking-curve-sources`を変更しない。
- Classic seedを当日coverageへ利用しただけではNext storeへ一括保存しない。新しいtailをAPIから取得したsourceだけ、既存のNext保存処理でprefixとtailを1 recordへまとめる。
- 保存payloadはfacility、stay date、scope、room group、endpoint、query、最初と最新のsource as-of、取得時刻、`max_room_count`、`booking_curve[].date`と`all` / `transient` / `group`の`this_year_room_sum`、分離したlandingへ限定する。sales、ADR、過去年値、raw response、request / response body、HAR、Cookie、token、credential、予約・顧客情報は保存しない。
- record keyはsource keyと最新source as-ofから決定し、Web Locksが利用可能な場合はfacility単位exclusive lock、通常取得のIndexedDBは`add` constraintで重複を防ぐ。限定補修だけは同じrecord keyをtransaction内で再読込し、facility / source / as-of / stay date / scope / query / landing / 保存済み日付集合が同一で、finite値が一つも変化・欠落せず、少なくとも1つのmissing / `null`がfiniteへ変わる場合だけ`put`する。beforeは同一as-ofの再取得がconstraintで保存されず内部`null`が残る状態、afterは欠損fieldだけを単調に充足する状態であり、DB version、record key、schema、retentionは変えない。rollbackは補修plannerと限定`put`を外して以後の補修を止める。取得済みfinite観測を`null`へ戻す破壊的migrationは行わない。保存成功後は、それ以前のpointと最初のsource as-ofを内包した同じsourceの最新1件、および施設単位最大4,096件だけを残す。上限超過時の削除対象はrecord keyだけから、source as-ofが古い順、同じas-ofではrecord keyの昇順で決め、全recordの本体を読み込まない。過去pointを含まない状態で旧recordだけを削除せず、削除対象はNext store内の超過recordに限定する。
- 保存中に届いた通常取得のresponseは、次の1 transactionでまとめて保存する（2026-12-25の利用者判断）。1 transactionごとに施設の保存件数を数えるため、1件ずつの保存では施設の上限4,096件に近いほど遅くなる。残るrecordは、1件ずつ保存した場合と同じとする。まとめるのは同じ施設とas-ofの最大32件とし、限定補修は1件ずつ保存する。まとめた保存に失敗した場合は1件ずつ保存し直し、保存できない1件に他を巻き込まない。route離脱、document hidden、context変更の時点で保存を待っていたresponseは破棄する。
- 進捗は`初回準備`または`本日差分`、処理件数、保存、重複保存回避、error、停止理由だけを画面内の非干渉領域へ表示する。bootstrapのsession上限で選んだqueueを処理し終えた場合は、全sourceの準備完了と誤読させず`今回分完了`とし、未確認の残りは次の可視sessionで確認することを表示する。施設名、stay date、room group名、rooms値、response内容は進捗表示やconsoleへ出さない。

## キャッシュと同期のルール

### キャッシュ範囲

- group 系キャッシュは `最終データ更新` 日付が変わるまで再利用してよい
- ただしキャッシュキーは施設単位でも分離し、異なる施設間で再利用しない
- 室タイプ別 booking curve キャッシュは `rm_room_group_id` を含め、ホテル全体キャッシュと分離する
- BCL-tuned reference curve の derived cache は `IndexedDB` に保存する。保存対象は、表示に必要な LT tick、rooms 値、算出種別、対象 scope、入力日付範囲、算出ロジック version、`as_of_date`、施設識別子、`rm_room_group_id` を含む圧縮済み payload とする
- derived cache の key は、少なくとも `facility_id`、`scope`、`target_stay_date` または `target_month + weekday`、`as_of_date`、`rm_room_group_id`、`curve_kind`、`algorithm_version` を含める
- first wave の derived cache は、TTL による自動失効ではなく、`as_of_date` と `algorithm_version` を key に含めて分離する。表示側は現在の key だけを読む。古い key の削除は、保存量または再計算頻度が問題になった時点で別 task として判断する
- `/api/v4/booking_curve` の raw source も `IndexedDB` 保存対象にする。raw source は response 改善、`0日前` と `ACT` の分離、将来の予測評価 dataset の入力証跡を兼ねる。
- raw source の key は、少なくとも施設識別子、`stay_date`、`as_of_date`、`fetched_at`、scope、`rm_room_group_id`、endpoint、query、schema version を含める。`booking_curve_raw_source:v2` 以降では、schema version が保存契約の一部であり、v1 rooms-only compact record と v2 rooms / sales / ADR compact record は別 key として扱う。
- raw source の read path は API 取得より先に参照する。IndexedDB に有効な raw source があれば API request を省略し、不足している stay_date と scope だけ API から取得する。
- raw source 保存開始前の過去 stay_date は、実績確定後に API 側で上書き済みの可能性があるため、本当の `0日前` と `ACT` を分離できる対象に含めない。
- 同じ derived cache key の計算が進行中の場合、重複 request を発行せず、進行中の計算結果を共有する
- 室タイプ別 reference curve は card が開かれた時点で取得・計算する。初期表示で全室タイプ分の履歴を一括取得しない
- 室タイプ別 booking curve は、まず current の実系列を表示し、reference curve は IndexedDB raw source と derived cache を優先して非同期で補う。これにより、室タイプ card を開く操作が reference curve 用の複数 API request の完了待ちで止まらないようにする。
- request 並列数と開始間隔は、下記「負荷制限」の profile（Classic）と冒頭の Next request profile に従う

### Warm Cache Queue

目的:

- トップカレンダーまたは Analyze 日付ページを開いたときに、近い宿泊日のホテル全体と室タイプ別 booking curve を IndexedDB raw source に少しずつ保存し、次回以降の current、reference curve、同曜日補助線の表示待ちを減らす。
- Revenue Assistant API への負荷を抑えるため、取得対象、取得順、同時取得数、1 回の稼働時間、クールダウン、停止条件を明示的に制限する。
- 取得状況を画面上に表示し、利用者が「取得中」「一時停止中」「上限到達」「エラーあり」を区別できるようにする。

取得対象:

- Analyze 日付ページを開いていない場合の初期対象は、現在の `as_of_date - 1日` から `as_of_date + 3か月` までの stay_date とする。`as_of_date - 1日` を含める理由は、直近で実績確定した ACT を raw source として保存し、`0日前` と `ACT` の分離や reference curve 評価に使える証跡を増やすためである。
- 各 stay_date について、ホテル全体と全室タイプの `/api/v4/booking_curve` raw source を対象にする。
- Analyze 日付ページを開いていない場合の取得順は、stay_date が近い順とする。同じ stay_date 内では、ホテル全体を先に取得し、その後に全室タイプを取得する。
- Analyze 日付ページを開いている場合は、利用者が見ている stay_date を最優先し、次にその stay_date を含む週、その次にその stay_date を含む月、その次に通常 warm cache 範囲を取得する。
- トップカレンダー由来の warm cache がクールダウン中または 1 回の稼働時間上限到達中でも、Analyze 日付ページを開いた場合は、Analyze 日付ページの priority queue を作り直して取得を開始する。Analyze 日付ページで利用者が見ている stay_date は、バックグラウンド取得より優先する。
- 優先 queue で同じ `facilityId + stayDate + asOfDate + scope + roomGroupId + endpoint + query + schema` が重複する場合は 1 件にまとめる。
- 施設識別子、stay_date、as_of_date、scope、rm_room_group_id が揃わないものは queue に入れない。

完了定義:

- warm cache の stay_date 単位の完了は、current 用 raw source だけではなく、reference curve と同曜日補助線の表示に必要な保存状態まで含めて判定する。
- `current raw source` は、対象 stay_date のホテル全体と全室タイプの `/api/v4/booking_curve` raw source を指す。
- `reference source raw source` は、対象 stay_date の `直近型カーブ` と `季節型カーブ` を算出するために必要な候補 stay_date の `/api/v4/booking_curve` raw source を指す。対象 scope はホテル全体と全室タイプとする。
- `derived reference curve` は、対象 stay_date、scope、rm_room_group_id、curve_kind、algorithm_version、as_of_date が一致する `直近型カーブ` と `季節型カーブ` の計算済み IndexedDB record を指す。
- `同曜日 raw source` は、対象 stay_date の `-14日`、`-7日`、`+7日`、`+14日` のホテル全体と全室タイプの `/api/v4/booking_curve` raw source を指す。
- 同曜日補助線は derived cache を必須にしない。同曜日 raw source が IndexedDB に揃っていれば、表示時に raw source を LT 軸へ整形して描画する。
- reference source raw source が不足している場合は、不足分だけ API から取得する。derived reference curve が不足している場合は、既存の reference curve core logic と derived cache store を使って計算し、IndexedDB に保存する。
- raw source、derived reference curve、同曜日 raw source のいずれかが不足している stay_date は、indicator 上では未完了または部分完了として扱う。

差分更新:

- warm cache における差分更新とは、前回 response との差分だけを保存することではなく、現在の `as_of_date` で未保存の raw source key だけを取得することを指す。
- 同じ `facilityId + stayDate + asOfDate + scope + roomGroupId + endpoint + query + schema` の raw source が IndexedDB に存在する場合、warm cache では API request を発行しない。
- `as_of_date` が変わった場合は、同じ stay_date と roomGroupId でも新しい観測 snapshot として別 key で保存する。
- 同じ key の response を通常経路で取得済みの場合も warm cache では skip する。
- 同じ key を上書き更新するのは、手動 refresh、schema version 変更、保存破損検知など明示的な理由がある場合だけとする。

エラーと再試行:

- warm cache task が失敗した場合、同じ task を即時連続再試行せず、retry 回数を増やした task として queue 末尾へ戻す。
- 同じ task の自動 retry は最大 2 回までとする。
- retry 予定が残っている失敗は、その stay_date を最終エラー扱いにしない。最大 retry 回数を超えた場合に、その stay_date をエラーありとして扱う。
- 連続エラー 3 回で warm cache 全体を一時停止する安全弁は維持する。
- 画面内 status では、通常のエラー数とは別に、retry 待ち task 数を確認できるようにする。

負荷制限:

- RAU が `loadBookingCurve()` から発行する `/api/v4/booking_curve` request は、current raw source、same-weekday source、reference source raw source のいずれでも、既定 high-throughput profile として request 開始間隔 35ms 以上、同時実行数 30 件以下にする。Revenue Assistant 本体が標準画面表示のために発行する request は RAU の制御対象ではない。
- `reference source raw source` を取得するために reference curve request scheduler へ投入した `/api/v4/booking_curve` request も、同じ request scheduler を通す。これにより、warm cache worker が最大 30 件並行で進んでいても、`/api/v4/booking_curve` request の開始間隔 35ms 以上と同時実行 30 件以下を維持する。
- request scheduler は optional priority として `interactive` / `background` を持ってよい。未指定は `background` とし、同一 priority 内 FIFO、同一 requestKey の pending dedupe、開始間隔、同時実行数、active request 非中断を維持する。queued の同一 requestKey が後から `interactive` として要求された場合は、active request を中断せず queued priority だけを上げてよい。
- Analyze `販売設定` タブで画面に出す current booking curve は、ホテル全体と室タイプ別 card のどちらも `interactive` priority として要求する。これは表示中の current line と summary が warm cache や reference source の background queue 待ちで欠けることを避けるためであり、reference curve、same-weekday、warm cache の取得対象、query、保存 schema、Revenue Assistant write API は変更しない。
- Analyze `販売設定` タブへ戻ったときは、React 側の tab mount が遅れる場合に備えて有限回の強制再同期を行ってよい。再同期は既存 `queueCalendarSync` の範囲に閉じ、無限 polling、認証回避、rate limit 回避、追加 write API は行わない。
- 配布版 `analyze-recommendations` smoke は、Analyze `販売設定` タブの主要表示として、overall summary、booking curve section、booking curve SVG、booking curve toggle をそれぞれ 1 件以上確認できない場合に fail とする。これは `RAU-AN-01` の描画欠けを再検出するための合格条件であり、runtime UI、API query、保存 schema、Revenue Assistant write API は変更しない。
- warm cache queue は最大 30 worker で処理してよい。worker は task queue の処理単位であり、実際の `/api/v4/booking_curve` request 開始間隔と同時実行数は `loadBookingCurve()` 側の request scheduler が制御する。
- IndexedDB または derived cache の既存 record により skip できる task は、API request を発行しないため、次 task へ即時に進めてよい。
- warm cache queue build 時の pre-scan は、`currentRaw` task または `sameWeekdayRaw` task と保存済み raw source の exact currentAsOf key が一致する場合だけ、その task を queue から除外してよい。exact key は facility、stay_date、as_of_date、scope、rm_room_group_id、endpoint、query、schema version を含む。`pastAsOf` と `none` は除外せず、hotel scope の保存済み record で roomGroup task を除外せず、別 roomGroup の保存済み record で candidate roomGroup task を除外しない。除外数は fetch performance marker と warm cache status summary で確認できる。
- 1 回の自動 warm cache 稼働時間は最大 10 分とする。
- 1 回の自動 warm cache 稼働時間に達した場合は、3 分以上のクールダウン時間を置いた後に自動再開する。
- 日次合計稼働時間の上限は設けない。負荷制御は、有限 queue、request 間隔、1 回の稼働時間、クールダウン、document hidden 中の既定一時停止、連続エラー停止で行う。
- document が hidden の間は自動取得を一時停止する。ただし、利用者が `候補データ優先取得` strip の `非表示中も取得` を ON にした場合だけ、レベアシタブを開いたまま別タブを見ている間も booking curve warm cache と月別優先取得を継続してよい。この opt-in は browser-local `localStorage` に保存し、既定値は OFF とする。非表示中も、既定 high-throughput profile の request 開始間隔 35ms 以上、同時実行 30 件以下、1 回 10 分上限、3 分 cooldown、連続 error 停止、HTTP 401 ログイン確認、HTTP 403 権限確認、HTTP 429 取得停止を維持する。
- `非表示中も取得` は自動再ログインを行わない。ログアウト、HTTP 401、認証切れらしい状態では取得を停止し、利用者に再ログインを促す表示に留める。userscript は ID、password、Cookie、token、credential を保存または自動入力しない。
- 先行月向けの待ち時間改善は、queue 順序、cache 再利用、high-throughput profile の組み合わせで扱う。月別優先取得で選んだ月、対象月 filter で選んだ月、表示中候補と一致する `currentRaw x roomGroup` task は、既存 queue 内で先に処理する候補にできる。取得済み raw source は cache hit として再取得しない。Revenue Assistant write API、rank 変更 POST、自動反映、一括反映にはこの boost を適用しない。
- HTTP 401 はログイン状態の確認が必要な状態として扱い、自動 retry を続けず一時停止する。
- HTTP 403 は権限または対象施設の確認が必要な状態として扱い、自動 retry を続けず一時停止する。
- HTTP 429 は request 頻度に対する制限として扱い、自動 retry や cooldown 継続ではなく、その取得 queue を即停止する。
- HTTP 5xx と network error は一時的な失敗候補として扱い、同じ task を最大 2 回まで queue 末尾へ戻す。ただし連続発生した場合は high-throughput profile を締める対象として停止し、画面内 status と fetch performance marker に停止理由を残す。
- 連続エラーが発生した場合は一時停止し、画面内 status でエラー件数と停止状態を表示する。`data-ra-fetch-performance-summary` には endpoint 別 high-throughput profile、HTTP error count、auto-tightened reason の sanitized 値だけを残す。
- 利用者が Analyze 画面で操作している間も、既存表示やクリック操作を妨げないように、取得は低優先度の queue として扱う。

画面内 status:

- 右下固定 indicator は表示しない。warm cache と競合価格 snapshot の状態は、利用者が次に確認する画面内の領域へ表示する。
- トップ画面では、`候補データ優先取得` strip、料金調整候補 list の直後、料金調整候補 list summary の近くのいずれかに表示する。固定表示で Revenue Assistant 標準 UI、料金調整候補 list、footer、固定 action を覆わない。
- Analyze 日付ページでは、Analyze 上部候補一覧、全体 summary、販売設定 UI root の近くに表示し、表示中 stay_date の booking curve / 競合価格状態として読める位置に置く。
- 最小表示は `待機中`、`取得中 完了日数 / 対象日数`、`一時停止中`、`クールダウン中`、`エラー n` を区別する。対象日数だけでは期間が分かりにくいため、最小表示にも `4/29〜5/29` のような対象日付範囲を含める。
- 詳細表示では、対象月または対象範囲、取得順、完了済み stay_date 範囲、現在取得中の stay_date と scope、保存数、skip 数、エラー数、最終取得時刻を確認できるようにする。
- 料金調整候補の表示中候補と一致する `currentRaw x roomGroup` task を優先処理している場合は、詳細表示に `候補優先` として総数、処理済み件数、保存件数、skip 件数、最終エラー件数、現在取得中の候補を表示する。この表示は既存 warm cache queue の並び替え結果を説明するためのものであり、取得対象期間、request 件数、request 間隔、同時取得数、停止条件は変更しない。
- 対象範囲は月名だけではなく、`対象 2026-04-29〜2026-05-29` のように開始日と終了日を明示する。
- 完了済み stay_date 範囲は、current raw source、reference source raw source、derived reference curve、同曜日 raw source がすべて揃った日付を、連続範囲として表示する。
- トップカレンダーの各日付セルには、warm cache の stay_date 単位の状態をセル下端の細い色ラインとして表示する。現在 warm cache queue の対象になっている日付は、`raw source`、`reference curve`、`同曜日` の合計 `done / total` に応じた progress bar として表示する。部分的に取得済みの日付は青、完了した日付は緑の全幅、取得エラーがある日付は赤の全幅とする。日付セル内の販売室数、団体室数、差分表示とは重ねない。
- warm cache queue が現在走っていない日付に、保存済み raw source の存在を表示する場合は、現在取得中の progress bar と同じ見た目にしない。IndexedDB に同じ施設と stay_date の `/api/v4/booking_curve` raw source が 1 件以上ある日付を、セル下端中央の短い静的ラインとして表示する。現在取得中の progress bar、完了、エラー表示がある場合は、それらを優先し、保存済みシグナルは上書きしない。
- 保存済みシグナルは、現在の `as_of_date` の raw source が 1 件以上ある日付と、過去 `as_of_date` の raw source だけがある日付を分ける。現在 `as_of_date` の raw source がある日付は緑の短い線、過去 `as_of_date` の raw source だけがある日付は灰色の短い線とする。この区別は raw source の存在を示すものであり、reference source raw source、derived reference curve、同曜日 raw source まで含めた完了を示すものではない。
- 完了日数は、完了定義を満たした stay_date の数を指す。取得が始まっているが完了していない stay_date は `進行 n日` として別に表示し、完了 0 日のままでも取得が進んでいることを確認できるようにする。
- トップカレンダーでは、表示中の月ごとに月別優先取得ボタンを `候補データ優先取得` strip として表示する。料金調整候補 list の host が解決できる場合は、初回表示から strip をカレンダー直後かつ料金調整候補 list 直前へ置く。料金調整候補 list の host が解決できない場合だけ、入口が消えないようにカレンダー上部へ fallback 表示する。ボタンは `YYYY-MM 優先取得` の短い文言、円形 progress、短い状態表示を持つ。状態は `未優先`、`待機中`、`取得中 n%`、`完了`、`クールダウン中`、`エラー n` を区別する。
- 月別優先取得ボタンを押した場合、その `YYYYMM` の全 stay_date を通常の直近日付 queue より前に置く。指定月の候補判断に必要な raw booking_curve を先に厚く取得するため、同じ月の current raw / same-weekday raw task は reference curve task より前に処理し、事前 scan で cache hit を queue から除外する。Analyze 日付ページを開いている場合の `priorityStayDate` は引き続き最優先であり、月別優先取得はトップカレンダー上の明示操作として扱う。
- 月別優先取得ボタンは、表示月ごとの優先取得入口と progress summary に加えて、全体 queue の短い状態も同じ strip 内に表示してよい。右下固定 indicator は使わない。
- 月別優先取得ボタンの入力は、表示中カレンダーの月であり、料金調整候補の行や候補件数から対象月を推定しない。配置は、利用者が優先取得後に確認する料金調整候補 list の直前を第一候補とする。これにより、取得入口、`対象月` filter、候補根拠の確認を同じ作業領域で続けて読めるようにする。候補 list host が描画前でも解決できる状態では、初回から候補 list の直前に strip を置く。候補 list host が解決できない状態だけカレンダー上部へ fallback し、入口が消えないようにする。カレンダー側と候補 list 側の二重配置は採用しない。理由は、同じ月の同じ取得処理に対する入口が 2 箇所に分かれると、どちらが現在の対象月 filter と連動するのかを誤読しやすいためである。
- `候補データ優先取得` strip には、`非表示中も取得` の opt-in toggle を表示してよい。ON の場合は strip の状態表示に `非表示中も取得ON` を含め、利用者が現在の取得条件を誤読しないようにする。
- 月別優先取得ボタンを押した場合、料金調整候補 list の `対象月` filter は押した月へ切り替える。カレンダー表示月は、押したボタンが表示中カレンダー上の月を表すため、追加で変更しない。`対象月` filter を切り替える理由は、取得完了後に利用者が同じ月の候補をすぐ確認できるようにするためである。filter 切替時は既存の filter 変更と同じく、表示上限を初期値 10 件へ戻し、開いている booking curve preview、競合価格 preview、rank change preview を閉じる。rank change pending がある場合は、未確定操作を隠さないため filter 切替を遅延するか、pending 行が見える状態を維持する。どちらを採る場合でも、pending 中の Revenue Assistant write API 送信条件、取消条件、5 秒 timer は変更しない。
- 料金調整候補 list の `対象月` filter を手動で変更した場合も、同じ月の booking curve warm cache priority を要求してよい。この要求は既存の月別優先取得 queue と同じ安全条件を使い、request 間隔、同時実行数、取得対象期間、保存 schema、Revenue Assistant write API endpoint、rank change payload は変更しない。filter 変更は表示条件を変える操作であり、queue 優先化は未保存 raw source の待ち時間を減らす補助として扱う。
- 月別優先取得の完了後は、料金調整候補 list 上部の summary に、対象月の再評価結果を短く表示してよい。比較する値は、取得開始直前と取得後再同期後の `対象月` filter 適用済み active candidate 件数、表示中候補件数、raw source 状態別件数、状態 badge の `取得中`、`確認不足`、`根拠あり` 件数である。表示文言は、`対象月 2026-08: 候補 +3件、確認不足 -5件` のような短い非数値中心の summary とし、金額、差額、percent、forecast 数値、sales / ADR 数値は出さない。比較結果は画面内 memory の一時 summary に留め、IndexedDB、localStorage、docs、Git 管理へ保存しない。保存する場合でも、最小識別情報は `facilityCacheKey`、対象 `YYYYMM`、比較時刻、件数差分、raw source 状態差分に限定し、request body、response body、raw trace、Cookie、token、credential、価格や在庫の非公開データは保存しない。
- 配布版 top smoke では、月別優先取得の high-throughput profile 確認として、RAU 発行 `/api/v4/booking_curve` の request count、HTTP status count、HTTP error count、最大 1 秒 burst request 開始件数、最小 request 開始間隔、最大同時 request 数、worker 表示、監視対象 write API POST 0 件を raw body なしで確認する。指定月の明示検証では `--top-click-warm-cache-month YYYYMM` で月別優先取得 button をクリックし、クリック可否、対象月 status、status text と、その後の RAU warm cache request metrics を同じ実行で確認する。Revenue Assistant 標準画面由来の同 endpoint request と RAU warm cache 由来 request は分けて表示し、RAU warm cache の判定は `X-RAU-Request: booking-curve` header 付き request に限定する。未取得 task が十分にある場合は、HTTP error 0 件、最大 1 秒 burst request 開始件数 10 req/s 以上、最小 request 開始間隔 25ms 以上、最大同時 request 数 30 件以下、最大同時 request 数 10 件以上到達を自動判定する。cache 済みで request count が少ない場合は、低 throughput を失敗扱いにせず、fallback 理由を出力する。
- Analyze 日付ページでは、利用者が開いている stay_date の取得状況を percentage と件数で表示する。例: `この日 71%（5/7）`。
- Analyze 日付ページの percentage は、少なくとも `raw source`、`reference curve`、`同曜日` の内訳を区別できる形にする。初期表示では `この日 raw 100% / 参考線 60% / 同曜日 100%` のように、どの段階が不足しているか分かる表示を優先する。
- Analyze 日付ページの indicator では、booking_curve warm cache とは別に、競合価格 snapshot の保存状態も表示する。表示する状態は、未取得、保存中、保存済み、前回 snapshot あり、競合施設未設定による skip、保存失敗を区別する。
- 競合価格 snapshot の詳細表示では、対象 stay_date、検索条件 signature、最終保存時刻、前回 snapshot の取得時刻、保存時点の競合施設数を確認できるようにする。
- `クールダウン中` の詳細表示では、自動再開までのおおよその残り時間を表示する。
- Indicator は取得を開始したこと、停止したこと、上限に達したことを利用者が把握するための表示であり、初期実装では取得対象の細かい編集 UI は持たせない。

画面別の読み込み状態契約:

- Top の `料金調整候補` は、現在の月次カレンダー表示範囲に対する `/api/v1/suggest/output/current_settings`、rank ladder、rank status、browser-local decision、保存済み `booking_curve_raw_source:v2` を使う。`基準日` は候補の `asOfDate` であり、`宿泊まで` の日数と current settings の観測日を示す。保存済み raw source は、候補別に `最新基準日あり`、`過去基準日あり`、`未保存`、`取得中`、`取得失敗` の非数値状態として表示できる。`最新基準日あり` は候補と同じ `asOfDate` の raw source がある状態を指す。`過去基準日あり` は同じ stay_date と roomGroup の raw source はあるが、候補と同じ `asOfDate` ではない状態を指す。`取得中` は warm cache の現在 task または queue に、同じ stay_date と roomGroup の `currentRaw` task が残っている状態を指す。
- Analyze 日付ページは、利用者が開いている stay_date を warm cache の最優先対象にする。表示上の基準日は `as_of_date` であり、indicator は `この日 raw`、`参考線`、`同曜日` の内訳を出す。保存済み raw source、derived reference curve、同曜日 raw source のいずれが不足しているかを分けて表示する。
- 競合価格タブは、競合価格 snapshot の保存状態を booking curve warm cache とは別の状態として表示する。対象 stay_date、検索条件 signature、最終保存時刻、前回 snapshot の有無、競合施設数、skip 理由、保存失敗を区別する。競合価格 snapshot を booking curve warm cache の完了定義へ混ぜない。
- 価格推移タブは、公式 `/api/v1/price_trends` から保存した `price-trend-records` を使う。初回表示では、表示中 stay_date の `roomType = 指定なし`、`mealType = NONE / BREAKFAST / DINNER / BREAKFAST_DINNER`、`guestCount = 1 / 2 / 3 / 4` の 16 request を優先する。これは既定の `部屋タイプ=指定なし`、`食事=指定なし`、人数別 4 panel を先に描画するための最小単位である。Nextは部屋タイプ別scopeをbackgroundで総当たり取得せず、利用者が部屋タイプfilterを明示選択した場合だけ、選択roomの不足する4食事 x 4人数を最大16 request、concurrency 2で取得する。保存済み record は `fetchedAt` を取得時刻として表示できるようにし、89 日より先または `yads` 空配列は対象外理由として扱う。
- 価格推移タブを開いたとき、同じ facility と stay_date の保存済み `price-trend-records` がある場合は、visible 16 scope の network fetch より先に保存済み graph を表示してよい。ただし `PriceTrendRecord` には batchDateKey がなく freshness policy が未確定であるため、保存済み record があることだけを理由に visible 16 scope の `/api/v1/price_trends` fetch を skip しない。保存済み graph を先に出す間は `保存済み表示・再取得中` と分かる meta を表示し、visible fetch 完了後は取得した record で更新する。
- 月次実績画面は、表示中の月のsnapshotを先に取得し、4か月先までの月と比べる年の月をそのあとに順次取得する。後の月の取得が遅い場合でも、届いた月から値を出す。

### Sync Timing

- 初回起動時に同期する
- analyze 日付ページへの画面内遷移時に再同期する
- `visibilitychange` と `focus` の復帰時に整合チェックを行う
- 整合チェックで group 系表示とキャッシュの不整合を検知した場合は、group 系キャッシュを破棄して再同期する
- reference curve は、必要な target と scope に対して userscript が取得キューへ明示的に投入したときだけ計算する。Analyze 日付優先 warm cache は、この明示的な取得キュー投入の一種として扱う

## Non-Functional Requirements

- single-page application の再描画に追従できること
- 同一日付、同一施設、同一 `最終データ更新` 日付では無駄な再取得を増やさないこと
- カレンダーと販売設定タブの既存レイアウトを壊さないこと

## Remaining Candidate Scope

### Analyze 上部の料金調整候補 read-only 表示

Analyze 日付ページ `/analyze/YYYY-MM-DD` では、開いている宿泊日と一致する料金調整候補を上部に read-only section として表示する。入力は top 料金調整候補 list と同じ current settings、rank ladder、curve evidence、user decision filter、resolved rank change filter、rank change history を使う。候補抽出条件は `candidate.stayDate` が Analyze 日付と一致することを最小条件にする。表示単位は `stayDate x roomGroup` である。

表示列は、部屋タイプ、現ランク、推奨、根拠、状態、前回変更に限定する。候補が 0 件の場合は、既存 Analyze UI を押しのけずに空状態を表示する。top list から `Analyzeで確認` で遷移した場合は、sessionStorage に保存した `stayDate`、`roomGroupId`、`roomGroupName`、reason summary が Analyze 日付と一致する場合だけ、該当候補 row と既存 roomGroup card を highlight する。URL 直打ち、別日付、別施設、別 roomGroup では highlight しない。

この section は read-only であり、`推奨反映`、`rank調整`、任意 rank select、一括反映、未選択行送信、自動反映、`price_ranks` 系 endpoint への POST は表示または実行しない。推奨レート金額、forecast 数値、sales / ADR 数値、競合価格の金額、差額、percent も表示しない。Revenue Assistant API request 範囲、request 件数、request 間隔、top list の candidate scoring は変更しない。

配布版 smoke では `--mode analyze-recommendations` を使い、Analyze page candidate、RAU Analyze candidate list root、候補 row count、empty count、highlight count、console / page error 件数、監視対象 write API POST 件数、userscript version を確認する。Analyze section 内に write 系 button が存在する場合、監視対象 write API POST が 0 件でない場合、mode と最終 URL が一致しない場合は pass としない。

Analyze 上部から `推奨反映` または一括反映を実装する前には、write 安全条件を別途再調査する。単一行 `POST /api/v1/lincoln/suggest` は top list の観測済み custom rank path として使えるが、Analyze 上部でも送信直前 current rank 再取得、rank status 再取得、同一 `stayDate x roomGroup` pending block、5 秒 pending、取消、反映確認を維持する必要がある。`POST /api/v1/lincoln/price_ranks`、`POST /api/v1/tema/price_ranks`、`POST /api/v1/neppan/price_ranks` を使う場合は、payload field、provider 差、CSRF、権限差、partial failure、error response、反映確認先が確認されるまで実装しない。

### Candidate 1: Performance Tuning

- 月送り時と販売設定タブ再描画時の体感速度を改善する
- 比較対象は request 並列数、先読み取得の単位、キャッシュ再利用単位とする

### Candidate 2: Competitor Price Table

- `/api/v5/competitor_prices` の現在値を販売設定タブへ埋め込むだけでは、Revenue Assistant 標準の競合価格タブと役割が重複するため、優先しない。Nextは2026-12-25の利用者判断により、ランクを決める場所で部屋タイプごとに比べる形（`RAU-UX-174`）だけを採用した
- RAU で競合価格を扱う場合は、取得時点つきの競合価格 snapshot を IndexedDB に保存し、直近で競合価格が上がったか、下がったか、自館の価格変更や booking curve 変化と前後関係があるかを追跡できる形を候補にする
- 競合価格 snapshot は、全日付、全競合、全条件を網羅取得するものではなく、Analyze 日付ページを開いた日付や、料金判断のために繰り返し確認された日付ほど観測履歴が厚くなる設計を第一候補にする。
- 取得トリガーは、競合価格タブを開いたときだけに限定しない。Analyze 日付ページを開いた時点で、その stay_date は料金判断の対象になっている可能性が高いため、競合価格 snapshot の候補に含める。
- Analyze 日付ページを開いた stay_date は、競合価格タブを開いたかどうかに関係なく、`指定なし`、`SINGLE`、`DOUBLE`、`TWIN`、`TRIPLE`、`FOUR_BEDS` の 6 snapshot を保存する。理由は、現在見ている宿泊日の競合価格 data は、操作履歴によって部屋タイプ別 snapshot の有無が変わると比較しにくいためである。
- Analyze 画面内で競合価格タブを開いた場合は、その stay_date の競合価格確認意図がより明確になったものとして、競合価格 snapshot の取得優先度を上げる。
- 競合価格タブを開いた時点で、single-page application の画面遷移直後などにより Analyze 日付、施設 cache key、batch date key がまだ確定していない場合でも、その競合価格タブ起点の取得要求を即時破棄してはならない。短時間の再試行で必要な context がそろった時点で、現在開いている stay_date の `competitor-tab` source として snapshot 保存と保存済み系列の読み直しを開始する。
- 競合価格タブを開いたときは、現在開いている stay_date の 6 snapshot を先に保存する。その保存後、同じ Analyze 日付ページを表示している間だけ、同週、同月の順に background queue で競合価格 snapshot を保存する。queue の各 stay_date も `指定なし`、`SINGLE`、`DOUBLE`、`TWIN`、`TRIPLE`、`FOUR_BEDS` の 6 snapshot を保存する。
- 競合価格 snapshot の background queue は、booking_curve warm cache queue へ混ぜない。競合価格 tab 起点の保存後に別の queue として進め、document hidden、別 Analyze 日付への遷移、batch date や facility cache key の変更を検知した場合は停止する。
- Indicator は競合価格 snapshot の background queue について、対象範囲、完了日数、対象日数、現在取得中の stay_date を表示する。利用者が同週、同月の取得が進んでいるか、止まっているかを判別できることを優先する。
- 競合価格 tab 起点で直近 30 日へ取得範囲を広げる案は後続候補とする。実装する場合は、同週、同月 queue との重複、request 数の上限、booking_curve warm cache との体感上の優先順位を再設計する。
- 競合価格 snapshot の取得は、booking_curve warm cache queue と同じ完了定義には含めない。indicator では同じ場所に表示しても、状態、skip、error、最終保存時刻は競合価格 snapshot 専用の値として扱う。
- 検索条件が違う競合価格 snapshot を同じ推移系列として扱わない。保存時には、検索条件 raw、検索条件 signature、取得元、取得時刻を必ず保持する。
- Classicの競合価格の RAU 追加表示は、販売設定タブには出さず、Revenue Assistant 標準の競合価格タブ内に閉じる。Nextは、標準の部屋cardの右の空きにも出す（`RAU-UX-174`）。
- 競合価格の RAU 追加表示の配置と見た目は、Nextでは`Competitor Price and Price Trend Tabs`（`RAU-UX-173`）を正とする。この節のうち人数別panel、toggle buttonの絞り込みはClassicの契約である。
- Classicの競合価格の RAU 追加表示は、Revenue Assistant 標準の競合価格表より下に置く。標準表の現在値確認を優先し、RAU 側は取得時点つき snapshot の推移確認を担当する。
- 競合価格の RAU 追加表示は、競合価格タブ本文が実際に表示されている場合だけ描画する。Nextの`RAU-UX-174`だけは、標準の部屋cardが実際に表示されている場合に描画する。競合価格タブの button や tab root だけを根拠に fallback 描画してはならない。販売設定タブや他タブの下部へ割り込まないことを優先する。
- 初期表示は表ではなく、取得日単位の最安値折れ線グラフを既定にする。グラフは `1名`、`2名`、`3名`、`4名` の人数別 panel とし、部屋タイプ別 panel にはしない。
- 各人数 panel では、自社と保存時点の競合施設を線として表示する。競合施設を後から入れ替えても、過去 snapshot の施設名と `yad_no` を現在の競合施設一覧で上書きしない。
- グラフの横軸は取得日、縦軸は価格とする。同じ取得日に複数 snapshot がある場合は、その取得日の最新 snapshot だけを代表として使う。取得時刻は保存データとして保持するが、初期表示の比較単位は日単位にする。
- グラフに使う価格は、対象人数、施設、取得日、現在の簡易絞り込み条件に一致する plan の最安値とする。これは Revenue Assistant 標準表で見る最安値の考え方と揃える。
- 部屋タイプと食事条件は、グラフ軸ではなく簡易絞り込みとして扱う。初期状態は指定なしとし、保存済み snapshot に含まれる `jalanFacilityRoomType` と `mealType` から選択肢を作る。選択 UI は pull-down ではなく toggle button とする。
- 部屋タイプの表示名は、API response の raw value をそのまま出すのではなく、利用者が読みやすい `シングル`、`ダブル`、`ツイン`、`トリプル`、`和洋室` などの日本語表記へ寄せる。raw value は保存データとして保持し、filter UIと各planの照合は同じ表示名正規化を通す。
- ClassicのグラフのTooltipは取得日軸ごとに表示し、その取得日の`施設 / 部屋タイプ / 価格 / 前回差分 / 自社との差`を mouse / keyboard の両方で確認できるようにする。
- warm cache indicator と競合価格表示が干渉する場合に備え、indicator は詳細を折りたためる最小化機能を持つ。最小化しても状態の要約は残し、再表示できるようにする。
- 検索条件 signature が違う競合価格 snapshot を同じ推移系列として扱わない。初期表示では同じ stay_date の保存済み snapshot を読み、最新の同一 signature 群だけを採用する。Nextの画面には signature を出さない。
- 初回調査では、Revenue Assistant に保存されている検索条件を無視して、絞り込みなし、または空条件に近い request で競合価格 data を取得できるかを確認する。
- 絞り込みなし取得が可能かどうかは、次の観点で判定する。
  - API endpoint と request method。
  - request query または payload に含まれる検索条件。
  - 検索条件なし、空条件、または初期条件で request できるか。
  - response に含まれる件数、ページング、上限件数。
  - response に人数、食事条件、部屋タイプ、プラン名、在庫状態、販売停止、満室、価格が含まれるか。
  - response 内の情報だけで、保存後に人数帯や食事条件で絞り込み直せるか。
  - Revenue Assistant 画面に保存されている検索条件が request にどう反映されるか。
- 絞り込みなし response が十分な条件情報を含む場合は、広めの raw snapshot を保存し、RAU 側で後から絞り込む方式を候補にする。response が画面条件に強く依存する場合は、検索条件 signature ごとに別系列として保存する。
- 初期表示は、snapshot が少ない段階でも人数別の最安値グラフを優先する。snapshot が 1 日分だけの場合は線ではなく点として表示し、蓄積後に自然に推移グラフとして読める形にする。
- 配布版 `competitor-prices` smoke は、Analyzeの標準競合価格tabと税込表示context、Classicが追加する`競合価格 最安値推移` overview、部屋 / 食事filter group、人数別4 panel、SVG、keyboard focus可能な日付hitboxを確認する。保存済みsnapshotがなくoverviewを描けない場合はpassとせず、missing evidenceとして扱う。console / page errorまたは監視対象write API POSTが1件以上なら他modeと同じくfailとする。

Next clean-room read-only contract (`RAU-UX-150` 第一段階):

- Next の追加表示は `/analyze/YYYY-MM-DD` の標準競合価格本文が実際に可視である場合だけ、標準表の直後へ 1 root を追加する。標準要素のstyleは変えない。他 tab、別 route、後発 Classic、重複 root を検知した場合は root / style を除去または fail closed とし、document hiddenでは未完了処理だけを止める。標準表を隠す、移動する、置換する処理は持たない。
- facility identity は既存の `GET /api/v2/yad/info` を 1 回だけ使って確認し、表示中の施設 label と一致する場合だけ保存済み履歴を描画する。競合履歴は既存 IndexedDB の `facility-stay-date` index を完全一致 key `[facilityId, stayDate]`、`readonly` transaction、固定上限 512 record で読む。同じ key の record が512件を超える場合だけ、同じ key 範囲の主キーを新しい順に key-only cursor（最大65,536 key）で走査し、condition signature と JST 取得日の組ごとに最新の 1 件を代表とし、代表が512件を超える場合は各 condition signature の最新を優先して、選んだ record だけを値で読む（最大512件）。走査上限や代表数の上限に達した場合は読取結果に `truncated` を付けるが、現在の表示はこれを区別しない。代表 record が検証で不正な場合に同じグループの次候補は読まない。database upgrade、record 全件の値読込、response 保存、新規 endpoint、background prefetch、storage write、Revenue Assistant write API は追加しない。
- 外部 record は schema version、facility、stay date、payload shape を検証してから使う。room type scope を選んだ後、最新の同一 condition signature 群だけを採用し、同じ JST 取得日に複数 record がある場合は最終取得 1 件を代表にする。過去 snapshot の競合施設名は現在の一覧で上書きしない。
- 施設別最安値、比べる日との差、採用部屋タイプと食事は、一覧とTooltip、`表で見る`の表で確認できる。0 件、IndexedDB 不在、read error は標準表を残したまま示す。最新の記録が今日のものでない場合はその日付を出し、保存済みの価格を最新として扱わない。
- この第一段階は既存保存履歴の表示だけを再接続する。Classic を無効化した後も新しい観測を蓄積する writer は含まれない。Next cutover 前に、保存対象、保存期間、削除方針、request 負荷、権限を Yellow zone 判断として固定し、利用者の明示承認後に別実装する。

Next bounded snapshot writer contract (`RAU-UX-150` 第二段階):

- 2026-07-23 の利用者明示承認に基づき、Next は `/analyze/YYYY-MM-DD` の標準競合価格本文が実際に可視で、`GET /api/v2/yad/info` の facility label が表示中 context と一致する場合だけ、表示中 stay date の競合価格 snapshot 保存を開始してよい。2026-12-25 の利用者承認により、販売設定 tab の標準の部屋cardが実際に可視の場合も、`RAU-UX-174`の条件で同じ保存を開始してよい。価格推移 tab、別 route、document hidden、facility mismatch では開始せず、開始後に対象 context が外れた場合は未完了 request を abort する。
- 保存 scope は食事指定なし、1〜6名を共通条件とし、部屋タイプ指定なしと `SINGLE / DOUBLE / TWIN / TRIPLE / FOUR_BEDS` の単独指定を合わせた6 snapshotとする。部屋タイプ指定なしresponseは全タイプを網羅する契約ではないため、specific 5条件の代用にしない。一方、`SEMI_DOUBLE`など単独指定が確認済みでないタイプは新規requestへ追加せず、指定なしresponse内の実plan値として保持する。
- `facilityId x stayDate x JST取得日 x 部屋タイプscope` が同じ有効recordをClassicまたはNextの履歴に持つscopeは再取得せず、不足scopeだけを補う。ただし`RAU-UX-177`が定める時刻より前に取ったrecordは不足として扱う。6 scopeがすべて有効なら、`/api/v2/competitors`と`/api/v5/competitor_prices`を発行しない。保存失敗は成功扱いにせず、次に標準競合価格本文を明示表示したとき、または販売設定 tab を開き直したときだけ不足scopeを再試行してよい。
- 未保存scopeの取得は、同一session、自施設、自分の権限内で既存の`GET /api/v2/competitors`を最大1回共有し、`GET /api/v5/competitor_prices`を不足scopeごとに最大6回、同時2件以下で使う。1回の表示で最大7 GETとし、response検証が全scopeで終わる前に新規recordを書かない。同一runの自動retry、週・月・前後日・他stay dateのbackground queue / prefetchは含めない。Revenue AssistantのPOST / PUT / PATCH / DELETE、自動再ログイン、認証回避、rate limit回避は行わない。
- Next は Classic の `revenue-assistant-competitor-price-snapshots` database を変更しない。Next 専用 database `revenue-assistant-next-competitor-price-snapshots`、store `competitor-price-snapshots` を version 1 で所有し、deterministic primary key により同一日保存を重複させない。複数 tab の同時取得は browser の exclusive lock を利用できる場合は同じ日次 key で直列化し、storage 側の `add` constraint を最終重複 guard とする。同じ日に取り直した場合は、同じ keyの古い Next recordを、新しい recordを保存する同じ transactionで置き換える。より新しい recordがすでにある場合は置き換えない。
- 保存 payload は graph の再構築に必要な facility / stay date / condition signature / query / fetchedAt / competitor set と、施設、人数、食事、部屋タイプ、価格に限定する。plan name、URL、price diff は保存せず `null` とし、raw response、request / response body dump、HAR、Cookie、token、credential、API key、予約・顧客情報は保存しない。
- Next 専用 store は同一`facilityId x stayDate`ごとに120観測日相当、最大720 recordを保持し、保存成功時に超過した古いNext recordだけを削除する。既存の部屋タイプ指定なしkeyは互換維持し、specific scopeだけroom typeを含むdeterministic keyを使う。Classic databaseとClassic recordは削除、移動、上書きしない。利用者が明示した削除UIやdatabase全削除は含めない。
- 表示 read path は Classic database と Next 専用 database をそれぞれ固定上限付き `readonly` で読み、schema / facility / stay date を検証した record を snapshot key で重複排除して統合する。一方が missing / unavailable / error でも他方の有効 record があれば表示を継続する。保存状態は画面に出さず、本日分を取得できない場合だけ文で知らせる。

Next booking curve clean-room contract (`RAU-UX-150` 第三段階A):

- Next の booking curve 補助表示は `/analyze/YYYY-MM-DD` の標準 booking curve 本文が実際に可視である場合だけ、sibling root を1つ追加する。配置と操作は`Booking Curve Tab`（`RAU-UX-172`）を正とする。他tab、別route、後発Classic、重複rootを検知した場合は未完了処理とroot / styleを除去し、document hiddenでは未完了処理だけを止める。
- facility identity は既存の `GET /api/v2/yad/info`、room-group mapping は既存の `GET /api/v1/suggest/output/current_settings` を、表示中stay dateに対して各最大1回だけ使う。画面の最終データ更新日を読めない、facility labelが一致しない、stay dateまたはroom-group idが一致しない場合は推測や名称fallbackで補わない。
- current / reference の入力は既存 `revenue-assistant-booking-curve-sources` database、`booking-curve-raw-sources` storeの `booking_curve_raw_source:v2` recordに限定する。選択中scopeの current stay date、直近型候補日、季節型候補日のdeterministic primary keyだけを1回の `readonly` transactionで読み、database upgrade、cursor scan、`GET /api/v4/booking_curve`、隣接日や他room-groupのbackground prefetch、derived cache write、storage writeを追加しない。
- 初期scopeはホテル全体とし、room-groupは利用者が標準の部屋タイプの並びで選んだ場合だけ読む。同一stay date内で読み終えたscopeはmemory cacheしてよいが、route / stay date離脱後へ持ち越さない。room-group名だけからidを推測せず、全room-groupのreferenceを先読みしない。
- 個人は`transient`、団体は`group`の直接値だけを使い、`all - group`で欠損を推測しない。current、`直近型`、`季節型` は同じ `360日前 ... 0日前 / ACT` 軸を使う。`0` は有効値、`null` は欠損として線を分断し、未着地stay dateの `ACT` は空のまま扱う。currentの`0日前`は宿泊日当日の実観測だけを使い、欠損時は線を分断する。referenceの`0日前`は本specの表示優先順に従い、表示専用補間を使う場合は表とTooltipで`（補間）`と示す。
- この第三段階Aだけではrank-change markerのlive取得を行わず、rank historyの有無はreference cacheのready / empty判定へ混ぜない。

Next booking curve rank-change contract (`RAU-UX-150` 第三段階B):

- 2026-07-23の利用者明示承認と`D-20260723-006`に基づき、可視な標準booking curve、または可視な販売設定surface、facility label guard、`current_settings`で確認済みのroom-group scopeが揃った場合だけ、表示中stay dateに対して `GET /api/v3/lincoln/suggest/status?filter_type=stay_date&from=YYYYMMDD&to=YYYYMMDD` を使う。ホテル全体scopeだけからroom固有rankを推測しない。同じfacility + stay dateのAnalyze表示contextでは、標準booking curve runtimeと販売設定runtimeのin-flight / 結果 / 失敗をmemory共有し、両surface合算で最大1 GETとする。room切替とtab再表示で追加取得せず、自動retryしない。一方のsurface離脱だけで他方が使用中の取得をabortせず、route、stay date、facilityの変更で全consumerがresetした場合は成功 / 失敗cacheを破棄し、document visibilityの離脱で全consumerが解放した未完了取得はabortする。
- rank取得はreference raw-cache reader、competitor writer、rank writeから分離した専用adapterが所有する。response rootの`suggest_statuses`と各eventをruntime validationし、stay date完全一致、非空`rm_room_group_id`、parse可能な`accepted_at -> completed_at -> suggest_calc_datetime`の優先timestamp、stringまたはnullの変更前後rankを満たすeventだけを採用する。optionalの`reflector_name`はstringの場合だけtrimし、欠損、null、空文字、string以外は変更者なしとして扱う。選択scopeとは`rm_room_group_id`で完全一致させ、room名fallbackを使わない。同一room-group・JST反映日では最新1件、stay dateまで0〜360日のeventだけを残す。
- response、正規化event、request / response body、HAR、Cookie、token、credentialをstorageへ保存しない。`reflector_name`は確認済みeventのpage-memory model、通常LT / marker Tooltip、同内容のaria labelだけで使い、折りたたみ履歴表、storage、console、diagnostics、`RAU-RR-66`のrank-learning DBへ渡さない。月・隣接日・他stay dateの取得、background prefetch、Revenue AssistantのPOST / PUT / PATCH / DELETE、自動反映、一括反映を追加しない。
- room-group scopeのcurrent booking curveに反映日以前の直接取得値があるeventだけを、LT bucket間を線形配置したrank markerとして選択中の区分のcurveへ描く。個人値は`transient`だけを使い、`all - group`で補わない。値がないeventはchart上へ推測配置せず、`表で見る`の調整の履歴には残す。取得に失敗した場合は、室数や参考線の不足と区別した文で知らせる。

Next booking curve adjustment-response display retirement (`RAU-UX-169`):

- どちらのタブでも`調整後のペース`section、event別card、pace解釈を表示しない。過去のrank変更はcurrent curve上のmarker、Tooltip、`表で見る`の調整の履歴で確認し、同じ履歴を別blockへ再掲しない。
- 廃止したevent別pace評価だけが所有していた`GET /api/v1/rank_sequences`はAnalyze表示時に開始しない。既存rank statusは同じfacility + stay dateのAnalyze表示contextで両surface合算最大1 GETを維持し、marker / Tooltip / detailsと`RAU-RR-66`の学習captureを継続する。
- `RAU-RR-66`のNext専用rank-learning DB、sanitized event / coverage、retention、episode modelは変更、削除、migrationしない。UI廃止を保存済み学習dataの削除条件にしない。
- 次回調整の方向や候補rankは`RAU-RR-67`の件数guard、matching、確度を満たした別sliceで扱う。現段階で`調整後のペース`を単純な方向表示へ置き換えず、根拠不足時は何も推測しない。
- fixtureでは、どちらのタブでも`調整後のペース`と専用attributeが0、標準chart、rank marker / Tooltip、調整の履歴が維持され、desktop / 390pxでNext root overflow 0、tab切替を含むrank sequences追加GET 0、Revenue Assistant write 0であることを確認する。

Next rank-response learning coverage contract (`RAU-RR-66`):

- 利用者が次の調整時にrank変更後の個人予約反応を判断できる期待値へ進む前に、既存Top calendarの可視範囲rank status 1 GETから、runtime validation済みの非PII eventと取得coverageだけを追加GETなしでNext専用storageへ蓄積する。新しいnetwork owner、background prefetch、current-rank snapshot、Revenue Assistant writeを追加しない。
- captureはfacility / as-of / visible stay-date range / document visible / current generationが一致したready responseだけを対象にする。stale / aborted / invalid / auth・rate-limit errorではwrite 0とし、writer / store失敗は既存calendar badge、booking curve取得、Analyze rank表示を止めない。保存field、DB / store / key、retention、migration / rollback、episode / 3日・7日coverage、no-change control停止条件は`docs/spec_003_rank_recommendation_signal.md`の`RAU-RR-66`契約を正とする。
- このsliceの本番UIは`RAU-RR-64`のevent別pace blockを表示せず、新しい期待値、確率、成功判定、推奨金額も出さない。first acceptanceはsyntheticなrank event / booking curveで独立episode、3日 / 7日exact coverage、censor / exclusion、事例不足を再現し、通常Chromeでは可視範囲rank statusが従来どおり最大1 GET、Revenue Assistant write 0、既存標準UI / Next root非干渉、sanitized store add / duplicate skip / pruneを確認する。

Next 90-day price trend read-only comparison contract (`RAU-UX-150` 第四段階):

- Nextの価格推移補助表示は `/analyze/YYYY-MM-DD` の標準価格推移本文が実際に可視で、`GET /api/v2/yad/info` のfacility labelが表示中contextと一致する場合だけ、標準の絞り込みの直前へsibling rootを1つ追加する。標準chart、filter、tabを隠す、置換する処理は持たず、他tab、別route、facility mismatch、後発Classic、重複rootではroot / styleを除去またはfail closedとし、document hiddenでは未完了処理だけを止める。配置と見た目は`Competitor Price and Price Trend Tabs`（`RAU-UX-173`）を正とする。
- data sourceは既存Classic IndexedDB database `revenue-assistant-price-trends`、store `price-trend-records`、index `facility-stayDate`から同一facility / stay dateのrecordを固定上限512件で1回だけ`readonly`読込する。`price_trend:v1` schema、facility、stay date、人数、食事、部屋、取得時刻、facility別pointをruntime validationし、同じ人数 / 食事 / 部屋scopeでは最新recordだけを使う。Classic DBを変更せず、`GET /api/v1/price_trends`、background prefetch、response保存、storage write、Revenue Assistant writeを追加しない。
- `部屋タイプ=指定なし`は7部屋タイプ x 4食事 x 4人数のspecific-room recordがすべて揃った場合だけspecific-room全体の最安へ切り替え、不完全な途中状態では`roomType=null` recordを使う。`食事=指定なし`は選択したroom scope内の保存済み食事タイプをfacility x lead timeごとの最安へ集約する。欠損scopeを0や別facilityで補わない。
- 競合価格と価格推移の絞り込みは、共通の分類・表示契約を使う。部屋タイプは`シングル / セミダブル / ダブル / ツイン / トリプル / フォース / スイート / 和室 / 和洋室`の正規化と同じ順序、食事は`素泊まり / 朝食 / 夕食 / 朝夕食`を正とする。2タブの選択は表示名で共有し、API固有のrequest valueと保存責務だけを各adapter / writerへ残す。
- この第四段階は保存済み履歴の比較表示だけを所有する。Nextを単独運用した後の新規観測を取得・保存する契約ではない。Next cutover前に、`/api/v1/price_trends`のrequest範囲と頻度、保存scope、retention、削除方針、freshness表示、権限と負荷を別Yellow zone判断として固定し、利用者の明示承認後に実装する。

Next 90-day price trend bounded acquisition / store contract (`RAU-UX-150` 第五段階):

- 2026-07-23の利用者明示承認、2026-08-15の`D-20260815-001`に基づき、Nextは `/analyze/YYYY-MM-DD` の標準価格推移本文が実際に可視で、facility label guardが一致し、document visibleで、stay dateがJST当日から89日先までの場合だけ取得・保存を開始してよい。他tab、別route、document hidden、facility mismatch、90日範囲外では開始せず、開始後にcontextが外れた場合は未完了requestをabortする。
- capture scopeは、選んでいる部屋タイプの条件（`すべての部屋タイプ`では `roomType=null`、部屋タイプを選んだ場合はそのroom）の、食事 `NONE` / `BREAKFAST` / `DINNER` / `BREAKFAST_DINNER`、人数1〜4の16scopeとする。利用者が条件を変えた場合だけ、新しい条件の16scopeを別batchとして取得する。Classic / Nextの有効recordを統合して同じJST取得日のscopeをskipし、選択batchの全16scopeが揃う場合はcompetitor / price trend requestを0件とする。不足時だけ `GET /api/v2/competitors`を最大1回、`GET /api/v1/price_trends`を不足scope数だけ最大16回、concurrency 2で使う。複数room自動取得、週・月・隣接日、他stay date、background prefetchは行わない。同じ表示contextでは成功、skip、unsupported、失敗をscope別にmemory再利用し、失敗を自動retryしない。document hiddenや他tabへの切替でbatchが中断された場合だけ、同じstay dateでそのbatchを再表示時に1回まで再開してよい。partial batchは保存しないため再開時は不足scopeを再取得する。2回目の中断では再開せず、本日分を取得できない場合の表示にする。宿泊日を移った直後で標準の内容がまだ前の日付のままの間は、取得を始めない。
- price trend request queryは表示中stay date、scopeの人数 / 食事、自施設と現在の競合施設idを持ち、specific room batchだけ`room_type_options[]`へ選択roomを1件付ける。responseはroot、stay date、source更新時刻、yad id、lead time、税込価格、statusをruntime validationし、requested stay date / yad scopeと一致する有限値だけを正規化する。raw response、request / response body、HAR、Cookie、token、credential、予約・顧客情報、plan name、URLは保存しない。選択batchの全scopeが完了する前に失敗した場合はpartial batchを保存しない。
- Next専用IndexedDB databaseは `revenue-assistant-next-price-trends`、storeは `price-trend-records`、versionは1とする。recordは既存比較modelが検証できる `price_trend:v1` の最小化shapeを使い、facility、stay date、guest、meal、room、JST取得日からdeterministic keyを作る。Web Locksを利用可能な場合は同じcapture keyをexclusiveにし、IDB `add` constraintを二重保存guardにする。Classic database `revenue-assistant-price-trends`は読込だけとし、schema、record、indexを変更しない。
- 保存成功時だけ、Next store内で同一facility / stay date / guest / meal / roomの最新1件を残し、施設単位でstay dateがJST当日より前または89日より先のrecordを削除する。さらに部屋指定なしと観測済み7room x 4食事 x 4人数 x 90日を失わない最大11,520件を上限とし、超過時はstay dateと取得時刻の古いrecordから削除する。自動pruneはNext専用storeだけを対象とし、delete UIはこの段階へ含めない。
- 表示はClassic / Nextの有効recordをschema / facility / stay date / scopeで検証して統合し、同一scopeは最新recordを使う。capture状態は画面に出さず、本日分を取得できない場合だけ文で知らせる。同日保存を価格freshnessの保証として扱わない。Revenue AssistantのPOST / PUT / PATCH / DELETE、自動反映、一括反映を追加しない。

公式 `価格推移` タブへの RAU 追加表示:

- `RAU-CP-11` の 2026-05-29 read-only 調査では、Analyze 画面に `data-testid="tab-priceTrends"` の公式 `価格推移` タブがあり、本文には `data-testid="price-trends-content"`、`price-trends-filter-item`、`price-trends-filter-button`、`price-trends-chart-header`、`price-trends-chart-header-yad-list-item`、`price-trends-content-updated-at` が存在することを確認した。chart は Recharts の wrapper と `svg` として描画されている。調査中に保存したのは DOM 挿入位置、test id、通信 endpoint の発生有無、response shape の field 名や型の範囲に限定し、HAR、raw trace、request body、response body、Cookie、token、credential、非公開価格データは repo に保存しない。
- 2026-05-29 の追加 read-only 調査で、公式 `価格推移` タブは `GET /api/v1/price_trends` を使うことを確認した。query は `stay_date`、`num_guests`、`meal_type`、`yad_nos[]` を持つ。response root は `latest_source_updated_at`、`stay_date`、`yads` を持つ。各 `yads[]` は `yad_no` と `price_trends[]` を持ち、各 `price_trends[]` は `date`、`lead_time_days`、`jalan_min_price`、`jalan_min_price_status` を持つ。89日より先の確認では HTTP 200 だが `yads` は空配列であり、RAU は対象外として表示する。
- 2026-05-29 の追加確認では、公式 `価格推移` タブの frontend bundle が `roomTypeOptions` を `GET /api/v1/price_trends` に渡していることを確認した。`decamelizeKeys` 後の有効 query は配列形式の `room_type_options[]` であり、`room_type_options[]=SINGLE`、`DOUBLE`、`TWIN`、`FOUR_BEDS` などの単独指定では response hash が指定なしと変わった。scalar 形式の `room_type_options=SINGLE` は指定なしと同じ response hash だったため、RAU は部屋タイプ別価格推移を `room_type_options[]` の単独指定 request として取得する。
- 公式 `価格推移` API の `meal_type` は単一値指定であり、指定なしで複数食事タイプをまとめて返す response ではない。RAU は `NONE`、`BREAKFAST`、`DINNER`、`BREAKFAST_DINNER` を個別 request として取得し、食事タイプ別に保存する。`食事` filter の `指定なし` は保存済み食事タイプ全体の最安値として集約し、食事タイプを選択した場合は該当 `mealType` scope の record だけを使う。
- 利用者方針では、公式 `価格推移` は 89 日以内の宿泊日に対して一定の lead time 内で取得できる別データ源である。ただし、89 日より先の宿泊日では取得できず、データ粒度が細かすぎてそのまま意思決定に向くとは限らない。RAU は既存の `競合価格` タブの IndexedDB snapshot グラフを置き換えず、公式 `価格推移` は直近日程の補助情報源として扱う。
- `RAU-CP-12` の更新後は、公式 `価格推移` タブの RAU 追加 graph は既存 `competitor-price-snapshots` を使わない。`価格推移` タブでは、公式 `/api/v1/price_trends` から人数 1 から 4 を個別に取得する。表示 series は `自社` と競合施設別 series とし、集計 series `競合最低価格` は表示しない。Classicは人数別 4 panel の graph と見出し`競合価格 最安値推移（90日版）`を使い、Nextは`Competitor Price and Price Trend Tabs`の一覧とgraphを使う。`公式価格推移` という表現は公式サイト自体の価格と誤読されやすいため使わない。
- 公式価格推移 data は既存 `competitor-price-snapshots` store へ混ぜず、IndexedDB database `revenue-assistant-price-trends`、store `price-trend-records` に保存する。record は `facilityId`、`stayDate`、`numGuests`、`mealType`、`roomType`、`roomTypeLabel`、`fetchedAt`、`endpoint`、`query`、`facilities`、`scope`、`payload` を持つ。`mealType` は `NONE`、`BREAKFAST`、`DINNER`、`BREAKFAST_DINNER` のいずれかとする。`roomType` と `roomTypeLabel` は、指定なし request では `null`、部屋タイプ別 request では `SINGLE`、`DOUBLE`、`TWIN`、`TRIPLE`、`FOUR_BEDS`、`WASHITSU`、`WAYOUSHITSU` のいずれかと表示 label を入れる。`payload.yads[].points[]` は `date`、`leadTimeDays`、`priceIncludingTax`、`status` を持つ。
- `価格推移` タブ側にも、`競合価格` タブと同じ`部屋タイプ`、`食事` の絞り込みを置く。Nextの部屋タイプ候補は、選択前に取得を開始できるよう`シングル / ダブル / ツイン / トリプル / フォース`を固定表示し、保存済みrecordに他の有効room scopeがある場合だけ共通の正規化順で追加する。食事候補は`素泊まり / 朝食 / 夕食 / 朝夕食`を固定表示する。部屋タイプを選んでいない場合は、7部屋タイプの全scopeが揃った場合だけspecific record全体を `facility x leadTime` ごとの最安値へ集約し、不完全な途中状態では指定なしrequestのrecordを使う。部屋タイプ選択時は対応する `room_type_options[]` 単独指定requestのrecordだけを使う。食事を選んでいない場合は選択room scopeの保存済み食事タイプ全体を `facility x leadTime` ごとの最安値へ集約し、食事タイプ選択時は該当 `mealType` scopeだけを使う。
- Classicの`競合価格` タブと `価格推移` タブの RAU graph tooltip は、列名を `施設`、`部屋タイプ`、`価格`、`前回差分`、`自社との差` に揃える。NextのTooltipと差の符号・色は`Competitor Price and Price Trend Tabs`を正とし、`自社との差`は施設の価格 - 自社の価格として符号を維持する。色だけを意味の唯一の手掛かりにせず、`+ / -`を残し、通常文字として白背景で読めるcontrastを保つ。
- `価格推移` タブを開いた場合、RAU は公式価格推移取得だけを開始し、既存 `competitor-tab` source の競合価格 snapshot 保存要求を開始しない。既存 `競合価格` タブでは、従来どおり `competitor-price-tax-included-text` 周辺に保存済み snapshot graph を表示し、IndexedDB snapshot 保存挙動も維持する。
- `RAU-CP-14`のClassic実装が持つ112 scope background queueは、Nextの取得契約へ引き継がない。Nextは、選んでいる部屋タイプの条件の4食事 x 4人数を最大16 GET / concurrency 2で補う。複数room、未選択room、週・月・隣接日を自動queueへ入れない。
- 価格推移captureはbooking curve coordinatorと競合価格snapshot queueへ混ぜない。`document.hidden`、別Analyze日付への遷移、施設context変更、価格推移本文の非表示で未完了requestをabortし、同一表示contextでは失敗を自動retryしない。利用者が別の有効roomを選択した場合は、現在の有限batch完了後に最新の選択roomだけを開始してよい。
- 未取得roomを選択した場合も絞り込みを消さず、本日分の取得中は淡い棒、取得後も価格がない場合は`この条件の価格はありません。`を出す。全room総数やbackground進捗を表示しない。
- filterだけの変更は保存済みrecordから同期再計算し、specific room batchの保存成功後にそのroomのmodel / graphを更新する。未完了または失敗batchのpartial responseは表示・保存へ混ぜず、標準graphと他の保存済みscopeを維持する。
- 価格推移タブを開いたときは、Classic / Nextの保存済み `price-trend-records` 読み込みとfacility context取得を並行開始してよい。保存済みrecordがある場合の先行graph表示、初期16scopeのsame-day skip、specific room選択時の最大16scope、query契約、`price_trend:v1`、Revenue Assistant write 0を維持する。context取得失敗時は安全側へ停止し、保存済み表示を最新扱いにしない。
- Classicの価格推移タブの loading、empty、failure、停止、retry 待ちでは、状態説明だけではなく次操作を表示し、HTTP 401 / 403 / 429 / 5xx、network error、89 日より先、IndexedDB 保存不可を区別する。Nextは、本日分を取得できない場合に再読み込みを促す1文だけを出し、価格推移 adapter、request 範囲、request 件数、保存 schema、Revenue Assistant write API は変更しない。
- `部屋タイプ=指定なし` のgraphは、7部屋タイプ x 4食事 x 4人数のspecific recordがすべて揃うまでは初期の指定なしrecordを使う。利用者選択により一部roomだけが保存された途中状態で、指定なしgraphを部分的なspecific集約へ切り替えない。
- browser-localの `localStorage["revenue-assistant:price-trends:v1:background-fixture"]` は旧Classic background queueの表示品質確認専用であり、Nextの取得・表示契約や合格条件に使わない。Nextはrepo内の合成fixtureで、共通filter、room選択、empty / error、desktop / mobileを外部通信とbrowser-local保存なしで確認する。
- データ取得速度の確認用に、RAU は `data-ra-fetch-performance-summary` の JSON marker を DOM へ出してよい。marker は price_trends の high-throughput profile、表示要求時刻、保存済み record 初回描画時刻、visible / background fetch の開始・完了時刻、visible / background scope count、cache read count、network fetch count、error count、HTTP error count、auto-tightened reason、competitor_prices の high-throughput profile、表示要求時刻、保存済み snapshot 初回描画時刻、visible / background fetch の開始・完了時刻、visible scope count、cache read count、network fetch count、error count、HTTP error count、auto-tightened reason と、booking_curve warm cache の high-throughput profile、queue build / completed 時刻、表示候補 currentRaw の fetched / skipped / errored count、preScanHitCount、Analyze reference の interactive queued / request started / request finished / first line painted / all lines painted / wait ms / max concurrent / min start interval、HTTP error count、auto-tightened reason だけを持つ。`localStorage["revenue-assistant:debug:fetch-performance"] === "1"` の場合だけ同じ sanitized summary を console に出してよい。response body、価格詳細、施設実データ、予約・在庫・顧客情報、Cookie、token、credential は marker、console、storage、docs に保存しない。この marker は計測補助であり、価格推移 API query、`PriceTrendRecord` 保存 schema、competitor price snapshot 保存 schema、booking_curve raw source 保存 schema、API query contract、cache freshness、network skip、Revenue Assistant write API は変更しない。

Candidate Performance Contracts:

- この節は `RAU-PERF-14` から `RAU-PERF-19` と `RAU-UX-134` のための performance contract である。既存の Revenue Assistant write API、rank change payload は変更しない。performance 実装を進める場合も、保存 schema、API query contract、request 総数を変える変更は別 task として扱う。
- `RAU-PERF-14` では、`RAU-PERF-09` の live observation 未完了 / blocked 履歴を引き継ぎ、price_trends、booking_curve、competitor 関連の baseline 再取得項目を定義した。live observation が取れる場合は CDP 9222 または通常 Chrome / Tampermonkey 実行版で `data-ra-fetch-performance-summary` を読む。取れない場合は fixture + manual observation の fallback 手順を使い、duration、request count、error count、timestamp、marker 有無だけを比較対象にする。competitor 関連は、競合価格 tab / top row preview の visible fetch started / completed、visible scope count、cache read count、network fetch count、error count、保存済み snapshot 初回描画時刻を baseline に含める。
- `RAU-PERF-15` では、competitor visible / user-facing fetch だけを最大 2 件の bounded parallel fetch にした。`RAU-PERF-19` では、この既定を最大 20 件へ緩め、background queue も 100ms / 最大 10 stay_date 相当で処理する。request 総数、競合価格 snapshot の検索条件 signature、保存 schema、API query contract は変えない。429 / 403 / 401 は即停止し、5xx / timeout / network error は締める対象として停止理由を marker に残す。
- `RAU-PERF-16` では、保存済み competitor price snapshot がある場合に network 完了前の cache-first 表示を行う。保存済み表示時は meta に `保存済み表示・再取得中` を出し、freshness 未確定のまま network fetch を skip しない。最新取得完了後は通常表示へ更新し、stale cache を最新値として誤認させない。
- `RAU-PERF-17` では、Analyze で表示中のホテル全体 reference curve と、開いている室タイプ card の初回 reference curve を `interactive` とし、warm cache の reference curve task、same-weekday、未表示客室 / 未表示月の補完取得は `background` とした。`RAU-PERF-19` では raw-source request scheduler を 100ms / concurrency 30 相当へ緩める。request 総数、API query contract、active request 非中断は維持する。reference curve は current line の描画を止めず、`recentOverall` と対象 segment の recent を先に反映し、seasonal / individual / group / same-weekday は後続で足してよい。
- interactive reference は、derived reference curve の pending compute dedupe によって background compute の完了待ちへ固定されないようにしてよい。ただし raw source request の同一 requestKey pending dedupe は維持し、同一 API request を重複発行しない。
- `RAU-PERF-18` では、endpoint-aware cooldown / backoff を採用候補にした。`RAU-PERF-19` では 401 / 403 / 429 を即停止、5xx / timeout / network error を連続発生時の縮退または停止対象として実装する。UI には軽い status を出すが、エラー詳細や response body は保存しない。
- `RAU-UX-134` では、request が速くなっても render や DOM 更新で体感が詰まっていないかを確認する。competitor preview / graph / table の再構築回数、background 進捗だけで graph 全体を再構築していないか、large DOM `replaceChildren()` が user-facing 操作で jank になっていないかを audit し、証拠がある場合だけ実装 task に分解する。
- `RAU-UX-136` では、料金調整候補から開く competitor preview の初期 roomType filter を `null` / 未指定にした。Analyze 側の競合価格 detail UI は既存どおり初期 filter 未指定を維持する。候補 roomType は note として残し、初期 preview は競合全体の価格帯を見落とさないため全体表示にする。request 件数、保存 schema、query contract、Revenue Assistant write API、rank change payload、candidate scoring / priority / confidence は変更しない。
- すべての planned performance improvements で、response body、価格詳細、予約情報、顧客情報、施設実データ、Cookie、token、credential は marker / log / storage / docs に保存しない。

月次実績画面の取得と保存の契約（画面の形は`Monthly Progress Screen`）:

- 月次実績画面の対象 route は `/monthly-progress/YYYY-MM` である。画面ごとの起動境界は `monthlyProgress` module に閉じ、top / analyze の observer、booking curve warm cache、競合価格 snapshot queue、価格推移 queue とは混ぜない。
- 入力データは `/api/v1/booking_curve/monthly` の response を、`facilityCacheKey x yearMonth x batchDateKey` 単位で保存した `monthly-progress` IndexedDB snapshot である。raw response body 全文、Cookie、token、credential、非公開データは docs や Git 管理へ保存しない。
- `RAU-MP-09` 以降の Next runtime は、Next 専用 IndexedDB `revenue-assistant-next-monthly-progress` version 1 / `monthly-booking-curve-snapshots` store を書込先とする。record は `facilityId x yearMonth x batchDateKey` の deterministic key、endpoint、query、取得時刻、schema version、runtime validation 後の `salesBased` / `roomBased` 最小 snapshot だけを持ち、同じ key は `add` constraint で上書きしない。Classic の `revenue-assistant-monthly-progress-history` version 1 は作成、upgrade、更新、削除しない。
- Next store に同じ batch の record がない場合だけ、Classic store の同一 `facilityCacheKey x yearMonth x batchDateKey` primary key を existing-database read-only helper で確認してよい。shape、facility、yearMonth、batchDateKey が完全一致する record だけを memory seed とし、Next store へ一括 copy または seed write しない。過去 batch を現在 batch として再解釈せず、Next record がある場合は常に Next を優先する。
- before は Classic と Next が Classic DB を共有する状態、after は Classic DB read-only seed + Next 専用 store である。既存 record の migration、削除、再解釈、自動 prune は行わず、retention と過去 batch 比較は別 gate のまま残す。rollback は runtime 接続を既知の版へ戻して Next store を未参照にし、Classic DB と Next DB の browser-local record は削除しない。
- 読み込む順は、まずrouteの表示中の月、次に4か月先までの月、最後に選んだ比べる年に必要な月とする。
- Next の default compare は前年とし、各対象月 response 内の `last_year_sum` を使うため前年比較だけを理由に別月を取得しない。初回は facility context GET を最大 1 回とし、APIの施設名が可視な施設文脈と一致しない場合、または可視な施設文脈を確認できない場合はmonthly GETと保存を開始しない。monthly GET は現在表示月 1 回 + 不足している未来 4か月の最大5回とし、現在表示月の後は100ms以上の開始間隔で直列取得する。batchDateKeyは、画面で観測できる `最終データ更新` を第1候補とする。標準月次画面がそのラベルをDOMへ出さない場合だけ、施設文脈一致後の現在表示月GET 1回から、runtime validation済みresponseの `updated_at` `YYYY-MM-DD` をbatchDateKeyへ変換する。このGETはbatch確認専用の追加requestにせず、同じresponseを現在表示月snapshot候補として使う。batch確定後にNext / Classicの同一primary keyを読み、完全一致recordがあれば既存優先でresponseを上書き保存せず、なければNext storeへadd-onlyで保存する。`updated_at`が欠損または不正な場合は実行日や系列末日から推測せず、未来月GETと保存を開始しない。このfallbackを含めても初回monthly GETは最大5、同じ `facility x route month x batchDateKey` sessionで比較年をすべて切り替えてもunique yearMonthごとに1回、最大15回とする。ただしhidden documentやchart非表示で中断（abort）した月は失敗として記録せず、再表示時に未取得月として再開してよい。この場合も実際に開始したmonthly GETの合計で最大15回を守る。401 / 403 / 429はpage reloadまで解除せず、比較年やmetricの切替、route月やbatchの変更でもfacility / monthly GETを再開しない。停止後は保存済みsnapshotだけで表示を切り替える。表示中の施設labelが取得済みfacilityと一致しなくなった場合は、旧施設のsnapshotを破棄して保存も行わない。標準画面が別の施設の表示に変わった場合は、施設の確認から1回だけ読み直す（`RAU-UX-175`）。それでも一致しない場合は、表示中の施設が再び変わるまで追加GETせずに施設不一致を表示する。前々年は対象月の前年 snapshot、3年前は対象月の2年前 snapshotに含まれる `last_year_sum` を使う。401 / 403 / 429 は即停止、その他の連続3 errorで停止し、同一sessionの自動retry、別route / hidden documentでの継続、Revenue Assistant writeを行わない。
- 表示の確認には`dev/fixtures/next-monthly-progress/`を使う。取得の入口だけを合成データに差し替え、取得の順序、上限、停止、保存は配信するcodeと同じものを通す。production entryへfixture moduleや切替keyを含めず、raw response body、Cookie、token、credential、非公開データを使わない。
- 同じ `yearMonth` の複数 `batchDateKey` snapshot の比較は、保存世代の選択、古い snapshot の保持方針、比較基準の表示を決める必要があるため、別taskとする。
- 既存 snapshot schema migration、料金調整候補 scoring への接続、月次実績の rank recommendation 入力化は別 task とする。

2026-04-30 の Chrome CDP 観測結果:

- Analyze 日付ページを開くと、Revenue Assistant 画面本体は `GET /api/v5/competitor_prices` を呼び出す。
- request には `x-requested-with: XMLHttpRequest` が必要である。この header がない同一 origin `fetch` は、同じ URL でも `400 BAD_REQUEST` になる。
- 画面本体の request query は、`date`、`min_num_guests`、`max_num_guests`、`meal_types[]`、`search_jalan_plan_name_contains`、`yad_nos[]` を含む。
- `yad_nos[]` は必須条件として扱う。`date`、宿泊人数範囲、食事条件があっても `yad_nos[]` がない request は `400 BAD_REQUEST` になる。
- 宿泊人数範囲は必須条件として扱う。`date`、食事条件、`yad_nos[]` があっても `min_num_guests` と `max_num_guests` がない request は `400 BAD_REQUEST` になる。
- `meal_types[]` は省略可能である。省略すると、`NONE`、`BREAKFAST` だけではなく、`DINNER`、`BREAKFAST_DINNER` を含む response が返る。
- `search_jalan_plan_name_contains` は、少なくとも空 keyword の状態では省略しても response shape と件数は変わらない。
- `min_num_guests=1`、`max_num_guests=6`、`meal_types[]` 省略の request は `200` で取得できる。response に実際に入る人数は、該当プランが存在する人数だけである。2026-04-30 の観測では、request は `1〜6名` でも response 内の `num_guests` は `1〜4` だった。
- `max_num_guests=10` は `400 BAD_REQUEST` になる。初期取得条件は、Revenue Assistant 画面の通常絞り込みが `1〜4名 / 素泊まり・朝のみ` であっても、RAU 側では `1〜6名 / 食事条件指定なし` を第一候補にする。
- response root は `own` と `competitors` を持つ。`own.plans[]` と `competitors[].plans[]` の各 plan は、`num_guests`、`meal_type`、`plan_name`、`jalan_facility_room_type`、`url`、`price`、`price_diff` を持つ。
- response には、在庫状態、販売停止、満室、ページング情報は含まれない。空室なしや販売停止を独立した状態として保存したい場合は、別 endpoint または画面表示の追加確認が必要である。
- response には、人数、食事条件、部屋タイプ、プラン名、競合施設識別子、価格、自社価格との差分が含まれるため、取得後に RAU 側で人数、食事条件、部屋タイプ、プラン名の再絞り込みは可能である。
- ただし、部屋タイプ指定なし response は各部屋タイプの plan を網羅しない。2026-05-01 の Chrome CDP 調査では、`jalan_room_types[]=TWIN` を単独指定すると、指定なし response には含まれなかった TWIN plan が返った。
- 部屋タイプ query は `jalan_room_types[]` を使う。`jalan_facility_room_types[]`、`jalan_facility_room_type`、`room_types[]` は 2026-05-01 の調査では部屋タイプ条件として効かなかった。
- 複数部屋タイプを同時指定しても、各部屋タイプの plan がすべて返るわけではない。`jalan_room_types[]=TWIN&jalan_room_types[]=DOUBLE` では、TWIN 単独指定では返る施設でも DOUBLE だけに寄るケースがあったため、部屋タイプ別 snapshot は単独 request として扱う。
- 部屋タイプ別 snapshot は、従来の `指定なし` snapshot を置き換えない。`指定なし` response には、Revenue Assistant の部屋タイプ絞り込み選択肢に独立して存在しない `SEMI_DOUBLE` や、raw room type が空のその他相当 plan が最安値として含まれる場合があるため、`指定なし` snapshot も保存し続ける。
- `SINGLE` 単独指定で `SEMI_DOUBLE` が返る場合はあるが、通常は `SINGLE` の最安値が優先して表出しやすい。`SEMI_DOUBLE` とその他相当 plan を後から確認できるように、表示時は実際に response で返った `jalanFacilityRoomType` を保持し、tooltip には `施設`、`部屋タイプ`、`価格`、`前回差分`、`自社との差` を表示する。
- ただし、競合施設一覧を指定しない広い raw snapshot は取得できない。初期の snapshot 保存単位は、`date`、宿泊人数範囲、競合施設一覧、任意の食事条件、任意のプラン名検索条件から作る検索条件 signature ごとに分ける。
- Revenue Assistant で扱う競合は自社に加えて最大 5 施設である。競合施設は後から入れ替え可能なため、保存時点の `yad_nos[]` と競合施設名を snapshot に保存し、後から現在の競合施設一覧だけを参照して過去 snapshot を解釈しない。
- 競合施設を入れ替えた場合、入れ替え前の競合施設と入れ替え後の競合施設を同じ施設として連結しない。施設単位の価格推移は `yad_no` ごとに追跡し、検索条件 signature は保存時点の `yad_nos[]` の集合を含めて作る。
- トップ料金調整候補 row から競合価格 graph を開く場合も、全候補や全日付を事前取得しない。押下された row の `stayDate` を対象日とし、既存競合施設、宿泊人数範囲、食事条件、部屋タイプ別 snapshot 保存契約を使って、cache hit なら保存済み snapshot を表示し、未取得または不足時だけ対象日の snapshot 取得を開始する。取得中、取得失敗、データなし、再取得、同一 `facility x stayDate` の in-flight 重複排除を UI と adapter の境界で扱う。preview は既存競合価格 snapshot series を読み、未保存時だけ既存 `competitor-tab` source の snapshot 保存処理を対象日に限定して呼ぶ。request body、response body、raw trace、HAR、Cookie、token、credential、価格や在庫の非公開データは Git 管理へ保存しない。

### Candidate 3: Booking Curve Phase 2

- BCL の `直近型カーブ` と `季節型カーブ` に相当する rooms-only reference curve を別系列として重ねる
- `団体` 系列は `個人 / 団体` toggle として追加し、既定は `個人` とする
- `直近同曜日カーブ` を、既定 OFF の補助線として追加する
- BCL-tuned reference curve の derived cache を `IndexedDB` へ保存し、request fan-out を抑える

## Open Questions

1. 月送りやタブ切替時の request 数をどこまで減らすべきか
2. 競合価格タブ内の人数別最安値グラフで、施設入れ替え後の過去施設をどこまで表示するか
3. Revenue Assistant の `/api/v4/booking_curve` response から、すべての履歴 stay_date で final rooms を安定して解決できるか
4. BCL の outlier row weights に相当する除外または重み補正を、Revenue Assistant だけで再現すべきか
5. 古い derived reference curve cache を削除する条件を、保存量または再計算頻度のどちらを基準に決めるか
