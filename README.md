# Trail Alert

現在地を中心に駅・バス停を探し、路線・方面別に発車と到着の予定時刻、残り時間、次便を表示するPWAです。

## 手元で起動

Python 3.9以降が必要です。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py
```

同じ端末で `http://localhost:8000` を開きます。iPhoneなど別の端末ではHTTPSのURLを使ってください。Safariの共有メニューから「ホーム画面に追加」を選び、表示される場合は「Webアプリとして開く」を有効にします。

## Cloudflareで公開

一時確認には、動作中のサーバーに対して `cloudflared tunnel --url http://127.0.0.1:8000` を実行します。生成されたHTTPS URLはトンネルとサーバーの稼働中に利用できます。固定URLでの公開は、Cloudflareアカウントで名前付きトンネルを作り、その公開ホスト名を常時稼働するサーバーに接続します。[Cloudflare Tunnel公式手順](https://developers.cloudflare.com/tunnel/get-started/)

## 時刻表と履歴

- 配信URLと出典を `feeds.json` に追加できます。通常の固定時刻GTFS Scheduleを扱います。運行間隔のみの便と遅延・運休による時刻補正は対象外です。
- サーバーは毎検索、配信元へ更新を確認します。取得済みZIPはSQLiteに保存し、通信の失敗時には保存した時刻表を表示します。ブラウザには最近の検索結果と検索履歴を保存します。「履歴を消去」で両方を削除できます。

近隣の鉄道駅は、国土交通省の[国土数値情報（鉄道データ・2022年度）](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2022.html)から自動で検出します。駅の線形座標を代表点に変換し、駅名・路線名・事業者を抽出したデータを使用しています。時刻表を取得できない駅も、駅の位置と徒歩ナビを表示します。北花田駅ではOsaka Metroの公式時刻表へ移動できます。

## 公開時刻表ファイル

伊勢鉄道と大阪府大東市コミュニティバス等の公開GTFSファイルを、認証やアクセスキーなしで取得します。各配信元へ検索時に更新を確認し、データの再配布条件に従って出典を表示します。Osaka Metro・阪急・JR西日本の駅は位置データで検索できますが、発車カウントダウンには公開アプリで利用できる時刻表ファイルが別途必要です。

### データの利用条件

- 伊勢鉄道の時刻表は [GTFSデータリポジトリ](https://gtfs-data.jp/search?agencyId=isetetu) で [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja) として公開されています。
- [大東市の令和8年度GTFS-JP](https://www.city.daito.lg.jp/site/kokyokotsu/68741.html) は CC BY 4.0 で、提供元を明記して利用・改変できます。
- 上記の時刻表は検索・表示用に加工し、アプリ内に提供元とライセンスを表示しています。ダウンロード済みのZIPはリポジトリに含めません。
- Osaka Metro・阪急・JRなどを収録する [Transitous掲載の Japan Rail フィード](https://transitous.org/sources/#japan-rail) は、そのフィード固有の利用条件をカタログやZIP内で確認できなかったため未接続です。Osaka Metroの公式時刻表はリンクで案内しています。 [Osaka Metroの利用案内](https://kensaku.osakametro.co.jp/route/howto.html)
