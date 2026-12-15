# clasp 操作。展開先は targets.mk に定義する。
#
#   make deploy           … 全展開先へ push してデプロイを更新
#   make deploy  t=main   … main だけへ
#   make deploy  t="main katariba"  … 複数を指定
#   make targets          … 定義済みの展開先一覧
#
# push / deploy / create-deploy は t を省くと全展開先が対象。
# pull / open / app / status は1つだけが対象で、展開先が
# 複数あるときは t の指定が要る。

COMMAND   := clasp
CLASP_DIR := .clasp.d

ifeq ($(wildcard targets.mk),)
$(error targets.mk がありません。targets.mk.example をコピーして、展開先のスクリプトIDを書いた targets.mk を用意してください)
endif

include targets.mk

.DEFAULT_GOAL := help

# --- 展開先の解決 -----------------------------------------------------------
# これらは必ずレシピの中で展開する。前提条件（:の右）に書くと、無関係な
# make を叩いたときにも $(error) が発火してしまう。

# targets.mk に無い名前を弾く
check_ = $(if $(filter-out $(TARGETS),$(1)),$(error 未定義の展開先です: $(filter-out $(TARGETS),$(1))（定義済み: $(TARGETS)）),$(1))

# 全展開先へ配る操作。t を省くと全部。
EACH = $(if $(t),$(call check_,$(t)),$(TARGETS))

# 1つだけを相手にする操作。t を省いたとき、展開先が1つならそれを使う。
ONE = $(if $(t),$(if $(word 2,$(t)),$(error この操作では展開先を1つだけ指定してください（指定: $(t)）),$(call check_,$(t))),$(if $(word 2,$(TARGETS)),$(error 対象の展開先を指定してください。例: t=$(firstword $(TARGETS))（定義済み: $(TARGETS)）),$(TARGETS)))

# デプロイIDの書き忘れは push の後に気付くと面倒なので、先に止める
need_deploy_id = $(if $(DEPLOY_ID_$(1)),,$(error DEPLOY_ID_$(1) が targets.mk にありません))

# .claspignore は必ず -I で明示的に渡す（clasp v3 は .clasp.json と同じ
# ディレクトリ = .clasp.d/ からしか探さないため）
IGNORE := $(if $(wildcard .claspignore),-I .claspignore)

CLASP = $(COMMAND) -P $(CLASP_DIR)/$(1).json $(IGNORE)

# 展開先ごとの機能の有無（targets.mk の PASSWORD_MAIL_<名前> := on|off。書かなければ off）
# push の直前に features.js へ書き出し、コードと一緒に送る
feature_ = $(if $(filter-out on off,$(PASSWORD_MAIL_$(1))),$(error PASSWORD_MAIL_$(1) は on か off にしてください（指定: $(PASSWORD_MAIL_$(1))）),$(if $(filter on,$(PASSWORD_MAIL_$(1))),true,false))
write_features = printf '// make が targets.mk から生成する。手で編集しない\nconst FEATURES = {\n  passwordMail: %s, // パスワード通知メール\n};\n' '$(call feature_,$(1))' > features.js && echo "    パスワード通知メール: $(call feature_,$(1))"

PROJECTS := $(foreach n,$(TARGETS),$(CLASP_DIR)/$(n).json)

# clasp のプロジェクトファイルは targets.mk から生成する（Git管理しない）。
# rootDir が ".." なので、push 対象はリポジトリ直下のファイルになる。
$(CLASP_DIR)/%.json: targets.mk
	@$(if $(SCRIPT_ID_$*),,$(error SCRIPT_ID_$* が targets.mk にありません))
	@mkdir -p $(@D)
	@printf '{\n  "scriptId": "%s",\n  "rootDir": "..",\n  "scriptExtensions": [".js", ".gs"],\n  "htmlExtensions": [".html"],\n  "jsonExtensions": [".json"],\n  "filePushOrder": [],\n  "skipSubdirectories": false\n}\n' '$(SCRIPT_ID_$*)' > $@

# --- 認証 -------------------------------------------------------------------

login:
	$(COMMAND) login

# --- 全展開先へ配る操作 -----------------------------------------------------

# スクリプトをクラウドに反映（マニフェストの上書き確認は省略する）
push: | $(PROJECTS)
	@for n in $(EACH); do $(MAKE) --no-print-directory _push t=$$n || exit 1; done

_push:
	@echo "==> [$(ONE)] $(NAME_$(ONE)) へ push"
	@$(call write_features,$(ONE))
	@$(call CLASP,$(ONE)) push --force

# 新しいデプロイを作成（URLが変わる。作ったら targets.mk の DEPLOY_ID を書き換えること）
create-deploy: | $(PROJECTS)
	$(if $(d),,$(error エラー: 引数 d が指定されていません。例: make create-deploy d=説明))
	@for n in $(EACH); do $(MAKE) --no-print-directory _create-deploy t=$$n d='$(d)' || exit 1; done

_create-deploy:
	@echo "==> [$(ONE)] $(NAME_$(ONE)) に新しいデプロイを作成"
	@$(call CLASP,$(ONE)) deploy --description "$(d)"

# push してデプロイを更新（URLは変わらない）。d=説明 は任意
deploy: | $(PROJECTS)
	@for n in $(EACH); do $(MAKE) --no-print-directory _deploy t=$$n d='$(d)' || exit 1; done

_deploy:
	@$(call need_deploy_id,$(ONE))
	@echo "==> [$(ONE)] $(NAME_$(ONE)) へデプロイ"
	@$(call write_features,$(ONE))
	@$(call CLASP,$(ONE)) push --force
	@$(call CLASP,$(ONE)) deploy --deploymentId $(DEPLOY_ID_$(ONE)) $(if $(d),--description "$(d)")

# --- 1つの展開先だけを相手にする操作 -----------------------------------------

# クラウドのスクリプトをローカルに取り込み
pull: | $(PROJECTS)
	@echo "==> [$(ONE)] $(NAME_$(ONE)) から pull"
	@$(call CLASP,$(ONE)) pull

# push される予定のファイルを確認する
status: | $(PROJECTS)
	@echo "==> [$(ONE)] $(NAME_$(ONE))"
	@$(call CLASP,$(ONE)) status

# スクリプトを開く
open: | $(PROJECTS)
	@$(call CLASP,$(ONE)) open-script

# webアプリを開く
app: | $(PROJECTS)
	@$(call need_deploy_id,$(ONE))
	@$(call CLASP,$(ONE)) open-web-app $(DEPLOY_ID_$(ONE))

# --- 情報表示 ---------------------------------------------------------------

# 定義済みの展開先一覧
targets:
	@echo "定義済みの展開先（targets.mk）"
	@$(foreach n,$(TARGETS),echo "  $(n)  $(NAME_$(n))"; echo "    script:  $(SCRIPT_ID_$(n))"; echo "    deploy:  $(DEPLOY_ID_$(n))"; echo "    パスワード通知メール: $(call feature_,$(n))";)

# GitHub のリポジトリをブラウザで開く
github:
	@gh browse

help:
	@echo "使い方: make <コマンド> [t=<展開先>]"
	@echo ""
	@echo "  全展開先が対象（t で絞れる。複数は t=\"a b\"）"
	@echo "    push            スクリプトをクラウドに反映"
	@echo "    deploy [d=説明] push してデプロイを更新（URLは変わらない）"
	@echo "    create-deploy d=説明  新しいデプロイを作成（URLが変わる）"
	@echo ""
	@echo "  1つの展開先が対象（複数あるときは t が要る）"
	@echo "    pull            クラウドのスクリプトを取り込み"
	@echo "    status          push される予定のファイルを確認"
	@echo "    open            スクリプトエディタを開く"
	@echo "    app             webアプリを開く"
	@echo ""
	@echo "  その他"
	@echo "    login           claspの認証"
	@echo "    targets         定義済みの展開先一覧"
	@echo "    github          GitHub のリポジトリを開く"
	@echo ""
	@echo "  定義済みの展開先: $(TARGETS)"

.PHONY: login push _push deploy _deploy create-deploy _create-deploy \
        pull status open app targets github help
