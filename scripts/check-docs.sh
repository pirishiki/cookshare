#!/usr/bin/env bash
# 文書の機械的な食いちがいを確かめる（リポジトリの直下で動かす：bash scripts/check-docs.sh）。
# 確かめること（これだけ。数の例・言い回し・見出しの食いちがいは、docs/checklist-before-writing.md の「A 文書」で人が確かめる）：
#   1. docs/ の下の *.md と直下の CLAUDE.md が、すべて README.md の「ドキュメントの一覧」の表（行頭が「| [」の行）に載っている
#   2. README.md・CLAUDE.md と docs/ の下の *.md の中の相対リンク（[文字](ファイル.md)）が、実在するファイルを指している
#      （コードの枠・`…` の中の例、http・メール、リポジトリの外（../../）、.md 以外は見ない。`#見出し` の有無は見ない）
#      見る書き方は `[文字](ファイル.md)` と `[文字](ファイル.md "タイトル")` だけ（空白入りのファイル名・参照式 `[ref]: x.md`・HTML の <a href> は見ない。使わない決まり）
#   3. コードの枠（```）が、どの文書でも閉じている（閉じていないと、以降のリンクを全部「コード」として読み飛ばしてしまう）
#   4. 行番号で文書の中を指す参照（「○○.md の N 行」「上の N 行」（N は 2 桁以上））がない（行が増えるとずれるので、名前で指す）
#   5. 「X.md の N 節「題」」「[文字](X.md) の N 節の「題」」の題が、参照先の文書に実在する。ファイル名のない「N 節の「題」」は、同じ文書の中に、参照を除いた本文で題を含む行がある（参照だけが何行あっても通らない。題が記号だけで空なら NG）
#   6. 「LM1〜LMn」「LF1〜LFn」の範囲の n が、docs/scenarios-limits.md の場面の表の最大の番号と同じ（場面を足したのに範囲が古い形。「LM1〜LM7・LM29〜…」のような一部の列挙は見ない）。
#      第 3 段階の「SC1〜SCn」（docs/screen-design-stage3.md）・「CK1〜CKn」「TP1〜TPn」「RV1〜RVn」（docs/scenarios-stage3.md）も同じ。
#      6-2：1 から始まらない範囲（「SC21〜SC38」など）も含め、LM・LF・SC・CK・TP・RV の範囲の終わりが、場面の表の最大より大きければ NG
#      （探す所：README.md・docs・backend/*_test.go・frontend/src/*.ts・frontend/src/testing/*.ts・frontend/src/components/*.vue・frontend/src/views/*.vue・e2e/*.mjs）
#   7. 同じ行に「本体はここだけ」と別の「本体は」が同居していない（決まりの本体が 2 か所になる形）
#   8. コードのコメントと文書の「X.md の N 節「題」」の題が、参照先の N 節の中にある（scripts/check-doc-refs.mjs。node が要る）
#   9. 手順書の段の表（scripts/check-runbook.mjs）
#  10. 「A/B で決めた分」の範囲「S1〜Sn」「P1〜Pn」が、設計書の箇条の最大と同じ（scripts/check-decision-ranges.mjs）
#  11. 負荷テストの道具の純粋な部品が、悪い例の表で止まる（scripts/perf/lib/pure.test.mjs・pure.remote.test.mjs・pure.remote2.test.mjs と node-parts.test.mjs。node-parts は node:sqlite を使うので、Node 26 が要る＝CI の docs job は setup-node で 26 を入れる。文書の検査ではないが、負荷テストは CI に載せないので、部品だけここで毎回確かめる）
#  12. CI の機械のフォントの確かめの部品が、悪い例の表で止まる（scripts/check-ci-fonts.test.mjs。本体 check-ci-fonts.mjs は CI の chrome-all の中でだけ動く）
#  13. リポジトリがいまも非公開だと言い切る文（「この非公開リポジトリ」など）がない（2026-12-05 に公開した）
#  14. 分かれ道の決めを、ユーザーが決めていないように読める古い言い方（未来形の「PR のとき A/B で確認する」もふくむ）がない（2026-12-05）
#  15. README.md に、250 字より長い行がない（表の行と画像の行は数えない。長くなったら表か入れ子の箇条書きに分ける。2026-12-06）
#   （上限の数・返事の文言が設計書とコードで同じかは、backend/limits_docs_test.go が確かめる）
set -euo pipefail

cd "$(dirname "$0")/.."
status=0

# CR を取り、コードの枠（```）の中を捨て、`…` の中の例を消して読む（例として書いたリンクを本物と見まちがえない）
# shellcheck disable=SC2016  # awk・sed の式は、シェルに展開させず、そのまま渡すため単引用符にしている
prose() {
  tr -d '\r' <"$1" | awk '/^```/ { skip = !skip; next } !skip' | sed -E 's/`[^`]*`//g'
}

# 直下の CLAUDE.md（作業の決まり。最初に読むもの）も文書として見る（README の表に載っているか・リンク・枠・行番号の参照）。
# 2-7 で足したとき、表に載せ忘れたのに、ここが docs/ の下だけを見ていたため止まらなかった
mapfile -t docs < <({ find docs -name '*.md'; [ -f CLAUDE.md ] && echo CLAUDE.md; } | LC_ALL=C sort)

# 1. README の表に載っていない文書。表の行（行頭が「| [」）だけを見る（本文のリンクだけで OK にしない）
readme_table=$(tr -d '\r' <README.md | grep -a '^| \[' || true)
for f in "${docs[@]}"; do
  # 表のリンクに #見出し が付いていても（`(docs/a.md#sec)`）載っているとみなす
  if ! grep -qaF -e "(${f})" -e "(${f}#" <<<"$readme_table"; then
    echo "NG: ${f} が README.md の「ドキュメントの一覧」の表にありません"
    status=1
  fi
done

# 3. コードの枠（```）が閉じていない文書（行数が奇数）
for src in README.md "${docs[@]}"; do
  fences=$(tr -d '\r' <"$src" | grep -ac '^```' || true)
  if [ $((fences % 2)) -ne 0 ]; then
    echo "NG: ${src} のコードの枠が閉じていません（枠の行が ${fences} 行＝奇数）"
    status=1
  fi
done

# 2. 壊れた相対リンク
for src in README.md "${docs[@]}"; do
  dir=$(dirname "$src")
  # [文字](リンク先) か [文字](リンク先 "タイトル") の、リンク先だけを取り出す
  while IFS= read -r link; do
    target=${link%%#*}   # ページ内の見出し（#…）は外す
    [ -z "$target" ] && continue
    case "$target" in
      http://* | https://* | mailto:*) continue ;;
      ../../*) continue ;; # リポジトリの外（cursor/review-findings。GitHub にはない）
      *.md) ;;
      *) continue ;;       # .md 以外（図・ソース・ディレクトリ）は見ない
    esac
    # 先頭が / のリンクは、リポジトリの直下から数える（GitHub の決まり）
    case "$target" in
      /*) path=".${target}" ;;
      *) path="${dir}/${target}" ;;
    esac
    if [ ! -f "$path" ]; then
      echo "NG: ${src} のリンク先 ${target} がありません"
      status=1
    fi
  done < <(prose "$src" | grep -aoE '\]\([^) ]+( "[^"]*")?\)' | sed -E 's/^\]\(//; s/( "[^"]*")?\)$//' || true)
done

# 4. 行番号で文書の中を指す参照（「○○.md の N 行」「上の N 行」（N は 2 桁以上））。行が増えるとずれる（2-7 で 1 行ずれていた）。
#    箇条・表の行・見出しの「名前」で指す決まり（checklist-before-writing.md の A3）。「ログに 1 行」のような数量の話は見ない
for src in README.md "${docs[@]}"; do
  # 「前の」「後の」は、前の字が区切り（行頭・空白・括弧・読点など）のときだけ見る（「最後の 10 行」「以前の 20 行」を巻き込まない）。
  # 日本語の字は、ロケールによらないよう、[...] ではなく ( | ) で並べる。数字と「行」の間の空白と、範囲（12・13／10〜20）も見る
  # -o：当たった所だけを出す（長い行を途中で切らない）
  if hits=$(prose "$src" | grep -anoE '\.md の ?[0-9]{2,}((・|〜|~|-)[0-9]+)* ?行|(^|[[:space:]]|（|\(|、|，|。|「|『|：|:|\|)(上|下|前|後)の ?[0-9]{2,}((・|〜|~|-)[0-9]+)* ?行'); then
    while IFS= read -r hit; do
      echo "NG: ${src} に行番号の参照があります（箇条・表の行の名前で指す）：${hit}"
      status=1
    done <<<"$hits"
  fi
done

# 5. 「○○.md の N 節「題」」の題が、参照先の文書に実在するか。ファイル名のない「N 節の「題」」は、同じ文書の別の行にも題があるか
#    （参照だけがあって、探しても着けない。2026-11-19 の上限の PR で「登録の 429」の箇条の頭の字が合わず、再レビューで出た）。
#    見る書き方は「X.md の N 節「題」」「X.md の N 節の「題」」（『』も可）と「N 節の「題」」だけ。強調（**）とコード（`）の記号は外して比べる
# 5 から先は、日本語の 1 字に ? を付ける・[^」』] で除く書き方を使うので、文字コードを UTF-8 にそろえる
# （ロケールが C だとバイト単位に壊れて、何にも当たらない。検査が黙って素通りしないよう、下の確かめで当たることを見る）
export LC_ALL=C.UTF-8
if [ "$(printf 'の' | grep -aoE '^.$' || true)" != "の" ]; then
  echo "NG: この環境では UTF-8 のロケール（C.UTF-8）が使えず、題の検査ができません"
  status=1
fi
plain() { tr -d '\r`*' <"$1"; }
# 参照のうち、ファイルが分かるもの：「X.md の N 節「題」」と「[文字](X.md) の N 節の「題」」。後者は先頭を「X.md 」に直して同じに扱う
FILE_REF='[A-Za-z0-9_./-]+\.md( の)? ?[0-9.]+ 節の?[「『][^」』]+[」』]'
LINK_REF='\]\([^) ]+\.md\)( ?の)? ?[0-9.]+ 節の?[「『][^」』]+[」』]'
SAME_REF='[0-9.]+ 節の[「『][^」』]+[」』]'
# 参照（上の 3 つ）の部分を消した本文のうち、題を含む行の数。grep -q は、見つけた時点で終わって前の tr を止める
# （pipefail で「見つからない」と誤って数える）ので、最後まで読んで件数を数える
body_count() {
  plain "$1" | sed -E -e "s/${FILE_REF}//g" -e "s/${LINK_REF}//g" -e "s/${SAME_REF}//g" | grep -acF -- "$2" || true
}
for src in README.md "${docs[@]}"; do
  dir=$(dirname "$src")
  # 5-1. ファイルが分かる参照
  while IFS= read -r hit; do
    hit=$(sed -E 's/^\]\(([^) ]+)\) ?の/\1 の/' <<<"$hit")
    file=${hit%% *}
    title=$(sed -E 's/^.*節の?[「『]//; s/[」』]$//' <<<"$hit")
    title=$(tr -d '`*' <<<"$title") # 題の中の強調・コードの記号は外す（参照先も plain で外して比べる）
    target=""
    for cand in "${dir}/${file}" "docs/${file}" "${file}"; do [ -f "$cand" ] && target=$cand && break; done
    if [ -z "$target" ]; then continue; fi # ファイルがないのは 2 の検査の担当
    # 参照そのものを消した本文で数える（参照だけが何行並んでも、題の本体があることにならない。自分の文書を指す参照も同じ）。
    # 題が記号だけで空になったときも NG（空の文字は全部の行に合ってしまうため）
    found=$(body_count "$target" "$title")
    if [ -z "$title" ] || [ "${found:-0}" -lt 1 ]; then
      echo "NG: ${src} の参照「${hit}」の題が、${target} に見つかりません"
      status=1
    fi
  done < <(prose "$src" | grep -aoE -e "$FILE_REF" -e "$LINK_REF" || true)
  # 5-2. ファイルが分からない参照（同じ文書の中）。上の参照を消してから探す
  while IFS= read -r line; do
    while IFS= read -r hit; do
      [ -z "$hit" ] && continue
      title=$(sed -E 's/^.*節の[「『]//; s/[」』]$//' <<<"$hit")
      title=$(tr -d '`*' <<<"$title")
      # 参照を消した本文に、題を含む行がなければ NG（空の題も NG）
      n=$(body_count "$src" "$title")
      if [ -z "$title" ] || [ "${n:-0}" -lt 1 ]; then
        echo "NG: ${src} の参照「${hit}」の題が、同じ文書の中に見つかりません"
        status=1
      fi
    done < <(sed -E -e "s/${FILE_REF}//g" -e "s/${LINK_REF}//g" <<<"$line" | grep -aoE '[0-9.]+ 節の[「『][^」』]+[」』]' || true)
  done < <(prose "$src" | grep -aE '[0-9.]+ 節の[「『]' || true)
done

# 6. 場面の番号の範囲（「LM1〜LM42」「LF1〜LF13」）が、場面の表の実際の最大の番号と同じか（場面を足したのに範囲が古い）。
#    対象は docs/scenarios-limits.md の LM・LF。ほかの場面の接頭辞（SR など）も、同じ形で足せる。
#    範囲の始まりが 1 のものだけ見る（「LM39〜LM42」のような一部の範囲は見ない）
#    2026-11-20（3-1 の画面の PR）：第 3 段階の場面（screen-design-stage3.md の SC・scenarios-stage3.md の CK・TP）も足した
#    （SC21〜 を足したとき、README の表の「SC1〜SC20」が古いままになる形を止める）
#    2026-11-22（3-2 の PR ②のレビュー）：scenarios-stage3.md の RV も足した（設計書の 14 節が「RV1〜RV7 と RV8 以降」と古い形だったため）
#    2026-11-27（3-4）：CM・FV・FL も足した（CM16・CM17 を足したのに、設計書の 14 節が「CM1〜CM15」のままだったため）。
#    GL は足さない：backend/cooks_test.go が「このファイルで扱う分」として「GL1〜GL8」と一部を指すため
for pair in docs/scenarios-limits.md:LM docs/scenarios-limits.md:LF docs/screen-design-stage3.md:SC docs/scenarios-stage3.md:CK docs/scenarios-stage3.md:TP docs/scenarios-stage3.md:RV docs/scenarios-stage3.md:MR docs/scenarios-stage3.md:CM docs/scenarios-stage3.md:FV docs/scenarios-stage3.md:FL; do
  table=${pair%%:*}
  pfx=${pair##*:}
  # 場面の行が 1 つもないとき（grep が失敗するとき）も、無言で止まらず、次の接頭辞へ進む
  max=$(tr -d '\r' <"$table" | grep -aoE "^\| ${pfx}[0-9]+ " | grep -aoE '[0-9]+' | sort -n | tail -1 || true)
  [ -z "$max" ] && continue
  while IFS= read -r hit; do
    case "$hit" in *"・${pfx}") continue ;; esac # 「LM1〜LM7・LM29〜…」のように一部を並べた書き方は見ない
    n=${hit##*"${pfx}"}
    if [ "$n" != "$max" ]; then
      echo "NG: 範囲「${hit}」が、場面の表の最大（${pfx}${max}）と食いちがいます"
      status=1
    fi
  done < <(grep -rahoE "${pfx}1〜${pfx}[0-9]+(・${pfx})?" README.md docs backend/*_test.go frontend/src/*.ts frontend/src/testing/*.ts frontend/src/components/*.vue frontend/src/views/*.vue e2e/*.mjs 2>/dev/null | sort -u || true)
  # 6-2. 1 から始まらない範囲（「SC21〜SC30」など一部の範囲）も含め、終わりの番号が場面の表の最大より大きい範囲は NG
  #      （表にない場面を指している＝場面を消した・番号を書きまちがえた。2026-11-20 の 3-1 の画面のレビュー指摘 12）。
  #      一部の範囲が「古い（最大より小さい）」かは、わざと一部を指すこともあるので機械では見ない（人が A2 で確かめる）
  while IFS= read -r hit; do
    m=${hit##*"${pfx}"}
    if [ "$m" -gt "$max" ]; then
      echo "NG: 範囲「${hit}」の終わりが、場面の表の最大（${pfx}${max}）より大きい（表にない場面を指しています）"
      status=1
    fi
  done < <(grep -rahoE "${pfx}[0-9]+〜${pfx}[0-9]+" README.md docs backend/*_test.go frontend/src/*.ts frontend/src/testing/*.ts frontend/src/components/*.vue frontend/src/views/*.vue e2e/*.mjs 2>/dev/null | sort -u || true)
done

# 7. 同じ行に「本体はここだけ」と「本体は（ほかの場所）」が同居していない（本体が 2 か所になる。2026-11-19 の上限の PR で、
#    直しの 1 文を足したときに、同じ行の末尾の本体の指定を見落として出た）
for src in README.md "${docs[@]}"; do
  if hits=$(prose "$src" | grep -anE '本体はここだけ.*本体は|本体は.*本体はここだけ'); then
    while IFS= read -r hit; do
      echo "NG: ${src} の同じ行に「本体はここだけ」と別の「本体は」があります：${hit:0:60}"
      status=1
    done <<<"$hits"
  fi
done

# 8. 「X.md の N 節「題」」の題が、参照先の **N 節の中** にあるか（コードのコメントと文書の本文）。
#    5 は文書のどこかにあれば通るので、節の番号の書きまちがいを止められない（2026-11-26：「早い返事」を 3 節でなく 5 節と書いた）。
#    検査の部品は scripts/check-doc-refs.mjs。先に、わざと壊した例で部品が止まることを確かめる
if ! command -v node >/dev/null 2>&1; then
  echo "NG: node がないので、節の中の題の検査ができません"
  status=1
else
  if ! out=$(node --test scripts/check-doc-refs.test.mjs 2>&1); then
    echo "NG: 節の中の題の検査の部品が、悪い例の表を通りません"
    echo "$out" | tail -30
    status=1
  fi
  node scripts/check-doc-refs.mjs || status=1
fi

# 9. 手順書の段の表（infrastructure.md の 5.0：段ごとの稼働・自動起動・やめるときの戻し方）。「手順の順番が自動で動くものと食いちがう」指摘が
#    5 回出たので機械にした（2026-11-27）。部品は scripts/check-runbook.mjs。先に、わざと壊した例で部品が止まることを確かめる
if command -v node >/dev/null 2>&1; then
  if ! out=$(node --test scripts/check-runbook.test.mjs 2>&1); then
    echo "NG: 手順書の検査の部品が、悪い例の表を通りません"
    echo "$out" | tail -30
    status=1
  fi
  node scripts/check-runbook.mjs || status=1
else
  echo "NG: node がないので、手順書の検査ができません"
  status=1
fi

# 10. 「A/B で決めた分」（PR のときにユーザーが A/B で確認する箇条 S・P）の範囲「S1〜Sn」が、箇条の最大と同じか。
#     古いと、足した箇条が PR の確認から漏れる（2026-11-28、3-4 の画面のレビュー M4：S1〜S28 のまま、箇条は S34 まで）。
#     部品は scripts/check-decision-ranges.mjs。先に、わざと壊した例で部品が止まることを確かめる
if command -v node >/dev/null 2>&1; then
  if ! out=$(node --test scripts/check-decision-ranges.test.mjs 2>&1); then
    echo "NG: A/B で決めた分の範囲の検査の部品が、悪い例の表を通りません"
    echo "$out" | tail -30
    status=1
  fi
  node scripts/check-decision-ranges.mjs || status=1
else
  echo "NG: node がないので、A/B で決めた分の範囲の検査ができません"
  status=1
fi

# 11. 負荷テストの道具（scripts/perf/）の純粋な部品（向き先の確かめ・状態番号の分け方・突き合わせ・合否）が、悪い例の表で止まるか。
#     負荷テストそのものは手元でだけ流す（performance-test.md の K8）ので、部品が壊れても CI では気づけない。ここで毎回確かめる（2026-12-02）
if command -v node >/dev/null 2>&1; then
  if ! out=$(node --test scripts/perf/lib/pure.test.mjs scripts/perf/lib/node-parts.test.mjs scripts/perf/lib/pure.remote.test.mjs scripts/perf/lib/pure.remote2.test.mjs 2>&1); then
    echo "NG: 負荷テストの道具の部品が、悪い例の表を通りません"
    echo "$out" | tail -30
    status=1
  fi
else
  echo "NG: node がないので、負荷テストの道具の部品の検査ができません"
  status=1
fi

# 13. 「この非公開リポジトリ」「いまは非公開」のように、リポジトリがいまも非公開だと言い切る文がない（2026-12-05 に公開した。
#     公開に合わせて本体〔requirements.md の 8 節の「自動チェック（CI）」の行〕を直したとき、同じことを書いた別の 2 か所が現在形のまま残った。
#     昔の話は「非公開だったとき」「公開するまでは」と過去形で書く）。見る所：README.md・CLAUDE.md・docs・ci.yml・backend のテスト
if hits=$(grep -rnE 'この非公開リポジトリ|いまは非公開|今は private|今は非公開|提出前に public' README.md CLAUDE.md docs .github/workflows backend/*_test.go 2>/dev/null); then
  echo "NG: リポジトリがいまも非公開だと言い切る文があります（公開済み。過去形に直すか、本体の行を参照にする）"
  echo "$hits" | cut -c1-200
  status=1
fi

# 14. 分かれ道の決めを、ユーザーが決めていないように読める古い言い方がない（2026-12-05 にユーザーが決定：分かれ道は、作る前に
#     ユーザーが A/B で決める。それまでの「先に作って、PR のときに A/B の表で確認する」形の記録は、「A/B で決めた分（ユーザーが
#     PR のときに A/B の表で確認した）」と書く）。マージ済みの決めに、未来形の「PR のとき A/B で確認する」が残る形も止める
#     （直したとき、同じ行に「確認した」と「確認する」が同居した所が 2 つあった）。見る所：README.md・docs
if hits=$(grep -rnE 'おすすめで(決め|進め|書い|作)|おすすめ[（〔]A[）〕]で|おすすめの A で|Claude が(選|決め)|分かれ道はお任せ|PR のとき(に)? ?A/B で(確認する|確かめる)' README.md docs --include='*.md' 2>/dev/null); then
  echo "NG: 分かれ道の決めの古い言い方があります（「A/B で決めた分」「ユーザーが PR のときに A/B の表で確認した」に直す。これからの分かれ道は、作る前にユーザーが決める）"
  echo "$hits" | cut -c1-200
  status=1
fi

# 15. README.md に、長すぎる 1 行（250 字より長い）がない（2026-12-06 にユーザーの指摘：レビューの指摘のたびに、同じ行の後ろへ
#     （ ）と文を足し続けて、1 つの箇条書きが 250〜1,000 字になり、読めなかった。長くなったら、表か入れ子の箇条書きに分ける）。
#     数えない行：表の行（行頭が「|」。列で区切られている）と、画像の行（行頭が「<img」。alt の説明が長い）。
#     バイトではなく字の数で数えるので、UTF-8 にそろえた awk を使う。見る所：README.md だけ（設計書は決まりの本体で、1 行が長い所がある）
if hits=$(tr -d '\r' <README.md | LC_ALL=C.UTF-8 awk '!/^\|/ && !/^<img/ && length($0) > 250 { printf "README.md:%d（%d 字）\n", NR, length($0) }'); [ -n "$hits" ]; then
  echo "NG: README.md に 250 字より長い行があります（表か、入れ子の短い箇条書きに分ける）"
  echo "$hits"
  status=1
fi

# 12. CI の機械のフォントの確かめ（scripts/check-ci-fonts.mjs）の部品が、悪い例の表で止まるか。
#     本体は CI の chrome-all の中でだけ動く（手元の Windows には fontconfig がない）ので、部品が壊れても手元では気づけない。ここで毎回確かめる（2026-12-05）
if command -v node >/dev/null 2>&1; then
  if ! out=$(node --test scripts/check-ci-fonts.test.mjs 2>&1); then
    echo "NG: CI の機械のフォントの確かめの部品が、悪い例の表を通りません"
    echo "$out" | tail -30
    status=1
  fi
else
  echo "NG: node がないので、CI の機械のフォントの確かめの部品の検査ができません"
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "OK: 文書の一覧とリンクに食いちがいはありません"
fi
exit "$status"
