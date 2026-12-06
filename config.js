// 公開用の config。受け口のURLだけは、リポジトリに置かない値として、公開時に差し込む。
//   LIFF_ID      … 設定済み（LINEログインチャネル 2013017575 の LIFF アプリ。公開してよい値）
//   RECEIVER_URL … 受け口（Apps Script ウェブアプリ）の /exec URL。ここには書かない。公開時に build_site.sh が .receiver_url から入れる
// トークン・チャネルシークレット・userId・シートID・フォルダIDは、ここにも他のファイルにも書かない。
window.HS_CONFIG = {
  LIFF_ID: '2013017575-8T81r2v6',
  RECEIVER_URL: 'https://script.google.com/macros/s/AKfycbzTj9i7OECXSfD_3Gp4y7gfvAM8GH4hDvF_Ofx2A9FfzLfbXLl7Nbs6prkyDRKPqLJm/exec'
};
