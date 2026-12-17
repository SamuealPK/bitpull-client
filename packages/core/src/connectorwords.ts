/**
 * The one-line descriptions of the connectors (connectors.ts) in the other 11 languages, one "id|text" per line;
 * "id+" is what the AI reads there, when the service also has keys for apps. English stays in the catalogues. A test
 * checks that every service has its line in every language: adding a connector means adding a line to each list.
 */
export const CONNECTOR_WORDS: Record<string, string> = {
  zh: `stripe|在线支付、订阅和发票。
paypal|使用 PayPal、银行卡和先买后付结账。
paddle|软件和订阅的官方代销商。
lemonsqueezy|销售数字产品和订阅，税务代办。
mollie|欧洲支付：银行卡、iDEAL、Bancontact、SEPA。
square|支付、门店收银和在线结账。
adyen|面向多国大型企业的支付。
braintree|PayPal 的银行卡和钱包支付。
razorpay|印度支付：UPI、银行卡、网银。
mercadopago|拉丁美洲的支付。
gocardless|直接扣款和银行付款。
coinbase-commerce|接受加密货币付款。
satispay|意大利和欧洲的手机支付。
klarna|先买后付。
revolut-pay|Revolut Business 在线支付。
supabase|Postgres 数据库、登录和文件存储。
firebase|Google 的 Firestore、登录和消息。
neon|无需管理服务器的 Postgres。
planetscale|无需管理服务器的 MySQL 和 Postgres。
turso|靠近用户的 SQLite 数据库（libSQL）。
upstash-redis|用于缓存、计数和队列的无服务器 Redis。
upstash-qstash|通过 HTTP 执行定时和延迟任务。
convex|带函数的响应式数据库。
appwrite|开源后端：数据库、登录、文件。
hasura|在你的数据库上即时生成 GraphQL。
nhost|Postgres、GraphQL、登录和文件。
pocketbase|单个文件的开源后端。
aws-s3|AWS 上的文件存储。
backblaze-b2|低价文件存储。
clerk|登录和用户管理。
auth0|企业应用的登录（Okta）。
openai|GPT 模型、图片、语音和嵌入。
anthropic|Claude 模型。
google-gemini|用于文字、图片和视频的 Gemini 模型。
mistral|欧洲的开源和商业模型。
groq|速度极快的开源模型。
together|云端的开源模型。
fireworks|响应迅速的开源模型。
replicate|运行图片、视频和音频模型。
huggingface|数千种可用的开源模型。
cohere|用于搜索、重排和聊天的模型。
perplexity|带网络搜索和来源的回答。
deepseek|低价的推理和聊天模型。
xai|Grok 模型。
openrouter|一个密钥使用数百种模型。
elevenlabs|自然的声音和语音。
stability|生成和编辑图片。
deepgram|语音转文字和语音代理。
assemblyai|转录和音频理解。
pinecone|用于 AI 搜索的向量数据库。
resend|用你自己的域名发送邮件。
sendgrid|Twilio 的邮件发送服务。
mailgun|收发邮件。
postmark|快速的事务邮件。
brevo|邮件、短信和营销（原 Sendinblue）。
mailersend|事务邮件和短信。
loops|面向 SaaS 的邮件：产品和营销。
amazon-ses|AWS 上的低价邮件。
twilio|短信、语音和 WhatsApp。
vonage|短信、语音和消息 API。
plivo|短信和语音。
telegram-bot|用机器人收发 Telegram 消息。
whatsapp-cloud|Meta 的 WhatsApp Business 消息。
slack-webhook|向 Slack 频道发送消息。
slack-bot|能发消息和回复的 Slack 应用。
zoom|创建会议并读取录制（使用你自己的 Server-to-Server OAuth 应用）。
box|Box 中的文件和文件夹（使用你自己的应用凭据）。
discord-webhook|向 Discord 频道发送消息。
discord-bot|带斜杠命令的 Discord 机器人。
teams-webhook|向 Teams 频道发送消息。
pusher|浏览器中的实时更新。
ably|实时消息和在线状态。
onesignal|推送通知、邮件和短信。
google-maps|地图、地点、路线和地理编码。
mapbox|自定义地图、地理编码和导航。
here|地图、路线和地理编码。
tomtom|地图、路况和路线。
opencage|全球地理编码。
geoapify|基于 OpenStreetMap 的地图、地点和路线。
locationiq|低价地理编码和地图。
what3words|三个词的地址。
radar|地理围栏、地理编码和地址补全。
openweather|当前天气和预报。
weatherapi|天气、预报和天文。
tomorrow-io|高度本地化的天气数据。
ipinfo|根据 IP 地址查询国家和城市。
ipgeolocation|根据 IP 查询位置、时区和货币。
hubspot|CRM：联系人、交易和表单。
mailchimp|新闻邮件和受众。
salesforce|规模最大的 CRM。
pipedrive|管理销售流程的 CRM。
zoho-crm|Zoho 套件的 CRM。
activecampaign|邮件营销自动化和 CRM。
klaviyo|面向网店的邮件和短信。
kit|面向创作者的新闻邮件。
customer-io|根据用户行为发送的消息。
intercom|客户消息和支持。
zendesk|服务台和工单。
freshdesk|服务台和工单。
crisp|在线聊天和共享收件箱。
attio|灵活的 CRM。
close|面向销售团队的 CRM。
beehiiv|新闻邮件平台。
shopify|网店：商品、购物车和订单。
woocommerce|WordPress 商店。
bigcommerce|网店平台。
gumroad|轻松销售数字产品。
ecwid|可添加到任何网站的商店。
printful|按需印刷和代发货。
printify|按需印刷。
shippo|运单和运费。
easypost|多家承运商的配送。
sendcloud|面向欧洲商店的配送。
snipcart|可添加到任何网站的购物车。
etsy|你的 Etsy 店铺商品。
medusa|开源电商后端。
swell|无固定界面的电商。
notion|把页面和数据库用作应用内容。
airtable|存放数据的表格数据库。
google-sheets|读写电子表格。
google-calendar|读取和添加日历事件。
calendly|预约链接和已安排的活动。
cal-com|开源的日程预约。
trello|看板、列表和卡片。
asana|任务和项目。
linear|面向产品团队的事务。
jira|Atlassian 的事务和项目。
clickup|任务、文档和目标。
monday|工作看板。
todoist|待办清单。
typeform|表单和问卷。
tally|免费表单。
zapier-webhook|从你的应用启动 Zap。
make-webhook|从你的应用启动 Make 场景。
n8n-webhook|从你的应用启动 n8n 工作流。
x|在 X 上读取和发布帖子。
meta-graph|Facebook 主页：帖子和消息。
instagram|展示你的帖子并发布照片和视频。
linkedin|在 LinkedIn 分享帖子。
youtube|视频、频道和播放列表。
tiktok|嵌入和发布 TikTok 视频。
pinterest|图钉和图板。
reddit|Reddit 的帖子和评论。
bluesky|在 Bluesky 发帖。
mastodon|在 Mastodon 服务器发帖。
twitch|直播、频道和剪辑。
spotify|音乐目录、播放列表和播放器。
cloudinary|图片和视频的上传、调整和分发。
imagekit|图片 CDN 和处理。
uploadcare|文件上传和图片 CDN。
mux|视频托管和流媒体。
vimeo|视频托管和播放器。
unsplash|免费的高质量照片。
pexels|免费照片和视频。
giphy|GIF 和贴纸。
cloudflare-stream|视频上传、编码和播放。
cloudflare-images|图片存储和调整大小。
bunny|CDN、存储和视频。
tmdb|电影和电视剧数据。
google-analytics|访问和事件（GA4）。
plausible|尊重隐私的网站统计。
posthog|产品分析、功能开关和回放。
mixpanel|产品分析。
amplitude|产品分析。
segment|收集事件并发送到其他工具。
sentry|错误跟踪。
better-stack|日志和可用性监控。
umami|简单、私密的统计。
fathom|隐私优先的统计。
github|仓库、议题和发布版本。
gitlab|仓库、议题和流水线。
vercel|Vercel 上的部署和项目。
netlify|Netlify 上的网站和构建。
cloudflare-api|你自己的 Cloudflare 账户：DNS、Workers AI 等。
algolia|快速搜索你的内容。
meilisearch|开源搜索引擎。
typesense|容忍拼写错误的开源搜索。
browserless|无头浏览器：截图、PDF、抓取。
scrapingbee|使用代理抓取网页。
firecrawl|把网站转换成供 AI 使用的干净文本。
apify|现成的抓取工具和自动化。
serpapi|以 JSON 返回搜索引擎结果。
exa|为 AI 打造的网络搜索。
tavily|面向 AI 代理的搜索 API。
turnstile|免费且私密的表单反机器人验证。
hcaptcha|表单反机器人验证。
recaptcha|Google 的反机器人验证。
google-login|你自己的 Google OAuth 客户端：显示你的应用名称，没有 BitPull 页面。
github-login|你自己的 GitHub OAuth 应用：显示你的应用名称，没有 BitPull 页面。
deepl|高质量翻译。
google-translate|翻译 100 多种语言。
exchangerate-api|货币汇率。
alpha-vantage|股票、外汇和加密货币价格。
coingecko|加密货币价格和市场数据。
finnhub|实时股票数据和新闻。
newsapi|来自众多来源的新闻标题。
hunter|查找和验证邮箱地址。
zerobounce|邮箱地址验证。
lob|通过邮政寄送信件和明信片。
docusign|电子签名。
pdfmonkey|用模板生成 PDF。
figma|设计和画框：可复制的布局、颜色、字体和文字。
zapier|Google 文档、云端硬盘、表格，以及你在 Zapier 中启用的数千个应用。
canva|设计和品牌套件：颜色、字体、文字。
context7|各种库和框架的最新文档。
deepwiki|公开 GitHub 仓库的讲解。
cloudflare-docs|Cloudflare 的文档（Workers、D1、R2……）。
google-drive|你选择的文档、表格、幻灯片和文件，以文本读取。
astro-docs|Astro 的文档。
stripe+|商品、价格和 Stripe 的文档。
supabase+|你的项目的表和结构。
hubspot+|联系人、公司和交易。
notion+|页面、数据库和笔记：需求、文字、菜单、价目表。
airtable+|库和表：要展示的商品、价格、列表。
asana+|任务、项目及其备注。
linear+|事务、项目及其说明：接下来做什么。
jira+|Jira 事务和 Confluence 页面。
monday+|看板、条目和更新。
sentry+|你的应用的错误及其发生位置。
github+|仓库、文件、议题和拉取请求。
vercel+|项目、部署及其日志。`,
  hi: `stripe|ऑनलाइन भुगतान, सदस्यता और बिल।
paypal|PayPal, कार्ड और बाद में भुगतान से चेकआउट।
paddle|सॉफ़्टवेयर और सदस्यता के लिए आधिकारिक विक्रेता।
lemonsqueezy|डिजिटल उत्पाद और सदस्यता बेचें, टैक्स शामिल।
mollie|यूरोपीय भुगतान: कार्ड, iDEAL, Bancontact, SEPA।
square|भुगतान, दुकान का काउंटर और ऑनलाइन चेकआउट।
adyen|कई देशों में बड़ी कंपनियों के भुगतान।
braintree|PayPal के कार्ड और वॉलेट भुगतान।
razorpay|भारत में भुगतान: UPI, कार्ड, नेटबैंकिंग।
mercadopago|लैटिन अमेरिका में भुगतान।
gocardless|डायरेक्ट डेबिट और बैंक भुगतान।
coinbase-commerce|क्रिप्टो में भुगतान लें।
satispay|इटली और यूरोप में मोबाइल भुगतान।
klarna|अभी खरीदें, बाद में चुकाएँ।
revolut-pay|Revolut Business के ऑनलाइन भुगतान।
supabase|Postgres डेटाबेस, लॉगिन और फ़ाइलें।
firebase|Google का Firestore, लॉगिन और मैसेजिंग।
neon|बिना सर्वर सँभाले Postgres।
planetscale|बिना सर्वर सँभाले MySQL और Postgres।
turso|उपयोगकर्ता के पास SQLite डेटाबेस (libSQL)।
upstash-redis|कैश, काउंटर और कतार के लिए सर्वरलेस Redis।
upstash-qstash|HTTP से तय समय और देरी वाले काम।
convex|फ़ंक्शन वाला रिएक्टिव डेटाबेस।
appwrite|ओपन सोर्स बैकएंड: डेटाबेस, लॉगिन, फ़ाइलें।
hasura|आपके डेटाबेस पर तुरंत GraphQL।
nhost|Postgres, GraphQL, लॉगिन और फ़ाइलें।
pocketbase|एक ही फ़ाइल में ओपन सोर्स बैकएंड।
aws-s3|AWS पर फ़ाइल स्टोरेज।
backblaze-b2|सस्ता फ़ाइल स्टोरेज।
clerk|लॉगिन और उपयोगकर्ता प्रबंधन।
auth0|बिज़नेस ऐप के लिए लॉगिन (Okta)।
openai|GPT मॉडल, चित्र, आवाज़ और एम्बेडिंग।
anthropic|Claude मॉडल।
google-gemini|टेक्स्ट, चित्र और वीडियो के लिए Gemini मॉडल।
mistral|यूरोपीय ओपन और व्यावसायिक मॉडल।
groq|बहुत तेज़ ओपन मॉडल।
together|क्लाउड में ओपन मॉडल।
fireworks|तेज़ जवाब वाले ओपन मॉडल।
replicate|चित्र, वीडियो और ऑडियो मॉडल चलाएँ।
huggingface|हज़ारों ओपन मॉडल का इस्तेमाल।
cohere|खोज, क्रम और चैट के मॉडल।
perplexity|वेब खोज और स्रोतों के साथ जवाब।
deepseek|सोच-विचार और चैट के सस्ते मॉडल।
xai|Grok मॉडल।
openrouter|एक कुंजी से सैकड़ों मॉडल।
elevenlabs|प्राकृतिक आवाज़ें और बोली।
stability|चित्र बनाना और सुधारना।
deepgram|बोली से टेक्स्ट और आवाज़ वाले एजेंट।
assemblyai|ट्रांसक्रिप्शन और ऑडियो की समझ।
pinecone|AI खोज के लिए वेक्टर डेटाबेस।
resend|आपके अपने डोमेन से ईमेल।
sendgrid|Twilio से ईमेल भेजना।
mailgun|ईमेल भेजना और पाना।
postmark|तेज़ लेनदेन ईमेल।
brevo|ईमेल, SMS और मार्केटिंग (पहले Sendinblue)।
mailersend|लेनदेन ईमेल और SMS।
loops|SaaS के लिए ईमेल: उत्पाद और मार्केटिंग।
amazon-ses|AWS पर सस्ता ईमेल।
twilio|SMS, कॉल और WhatsApp।
vonage|SMS, कॉल और मैसेज API।
plivo|SMS और कॉल।
telegram-bot|बॉट से Telegram संदेश भेजें और पाएँ।
whatsapp-cloud|Meta के WhatsApp Business संदेश।
slack-webhook|Slack चैनल में संदेश भेजें।
slack-bot|Slack ऐप जो लिखता और जवाब देता है।
zoom|मीटिंग बनाता और रिकॉर्डिंग पढ़ता है (आपके Server-to-Server OAuth ऐप से)।
box|Box की फ़ाइलें और फ़ोल्डर (आपके ऐप की पहचान से)।
discord-webhook|Discord चैनल में संदेश भेजें।
discord-bot|स्लैश कमांड वाला Discord बॉट।
teams-webhook|Teams चैनल में संदेश भेजें।
pusher|ब्राउज़र में तुरंत अपडेट।
ably|तुरंत संदेश और मौजूदगी।
onesignal|पुश सूचनाएँ, ईमेल और SMS।
google-maps|नक्शे, जगहें, रास्ते और निर्देशांक।
mapbox|अपने नक्शे, निर्देशांक और दिशाएँ।
here|नक्शे, रास्ते और निर्देशांक।
tomtom|नक्शे, ट्रैफ़िक और रास्ते।
opencage|दुनिया भर के निर्देशांक।
geoapify|OpenStreetMap पर नक्शे, जगहें और रास्ते।
locationiq|कम कीमत में निर्देशांक और नक्शे।
what3words|तीन शब्दों वाले पते।
radar|क्षेत्र सीमा, निर्देशांक और पते के सुझाव।
openweather|अभी का मौसम और पूर्वानुमान।
weatherapi|मौसम, पूर्वानुमान और खगोल।
tomorrow-io|बहुत स्थानीय मौसम डेटा।
ipinfo|IP पते से देश और शहर।
ipgeolocation|IP से जगह, समय क्षेत्र और मुद्रा।
hubspot|CRM: संपर्क, सौदे और फ़ॉर्म।
mailchimp|न्यूज़लेटर और पाठक वर्ग।
salesforce|सबसे बड़ा CRM।
pipedrive|बिक्री के चरणों का CRM।
zoho-crm|Zoho सूट का CRM।
activecampaign|अपने आप चलने वाला ईमेल मार्केटिंग और CRM।
klaviyo|ऑनलाइन दुकानों के लिए ईमेल और SMS।
kit|क्रिएटर के लिए न्यूज़लेटर।
customer-io|उपयोगकर्ता के काम के अनुसार संदेश।
intercom|ग्राहक संदेश और सहायता।
zendesk|हेल्प डेस्क और टिकट।
freshdesk|हेल्प डेस्क और टिकट।
crisp|लाइव चैट और साझा इनबॉक्स।
attio|लचीला CRM।
close|बिक्री टीमों के लिए CRM।
beehiiv|न्यूज़लेटर प्लेटफ़ॉर्म।
shopify|ऑनलाइन दुकान: उत्पाद, कार्ट और ऑर्डर।
woocommerce|WordPress दुकानें।
bigcommerce|ऑनलाइन दुकान प्लेटफ़ॉर्म।
gumroad|डिजिटल उत्पाद आसानी से बेचें।
ecwid|किसी भी साइट में जोड़ने वाली दुकान।
printful|माँग पर छपाई और ड्रॉपशिपिंग।
printify|माँग पर छपाई।
shippo|शिपिंग लेबल और दरें।
easypost|कई कूरियर से शिपिंग।
sendcloud|यूरोपीय दुकानों के लिए शिपिंग।
snipcart|किसी भी साइट में जोड़ने वाला कार्ट।
etsy|आपकी Etsy दुकान के उत्पाद।
medusa|ओपन सोर्स कॉमर्स बैकएंड।
swell|बिना तय रूप वाला कॉमर्स।
notion|आपके ऐप की सामग्री के रूप में पेज और डेटाबेस।
airtable|आपके डेटा के लिए तालिका और डेटाबेस।
google-sheets|स्प्रेडशीट पढ़ें और लिखें।
google-calendar|कैलेंडर के कार्यक्रम पढ़ें और जोड़ें।
calendly|बुकिंग लिंक और तय कार्यक्रम।
cal-com|ओपन सोर्स समय निर्धारण।
trello|बोर्ड, सूचियाँ और कार्ड।
asana|काम और प्रोजेक्ट।
linear|उत्पाद टीमों के लिए इश्यू।
jira|Atlassian के इश्यू और प्रोजेक्ट।
clickup|काम, दस्तावेज़ और लक्ष्य।
monday|काम के बोर्ड।
todoist|करने वाले कामों की सूचियाँ।
typeform|फ़ॉर्म और सर्वे।
tally|मुफ़्त फ़ॉर्म।
zapier-webhook|अपने ऐप से Zap शुरू करें।
make-webhook|अपने ऐप से Make सिनेरियो शुरू करें।
n8n-webhook|अपने ऐप से n8n वर्कफ़्लो शुरू करें।
x|X पर पोस्ट पढ़ें और प्रकाशित करें।
meta-graph|Facebook पेज: पोस्ट और संदेश।
instagram|अपनी पोस्ट दिखाएँ और फ़ोटो व वीडियो प्रकाशित करें।
linkedin|LinkedIn पर पोस्ट साझा करें।
youtube|वीडियो, चैनल और प्लेलिस्ट।
tiktok|TikTok वीडियो लगाएँ और प्रकाशित करें।
pinterest|पिन और बोर्ड।
reddit|Reddit की पोस्ट और टिप्पणियाँ।
bluesky|Bluesky पर पोस्ट करें।
mastodon|Mastodon सर्वर पर पोस्ट करें।
twitch|लाइव, चैनल और क्लिप।
spotify|संगीत सूची, प्लेलिस्ट और प्लेयर।
cloudinary|चित्र और वीडियो अपलोड, आकार और वितरण।
imagekit|चित्र CDN और बदलाव।
uploadcare|फ़ाइल अपलोड और चित्र CDN।
mux|वीडियो होस्टिंग और स्ट्रीमिंग।
vimeo|वीडियो होस्टिंग और प्लेयर।
unsplash|मुफ़्त उच्च गुणवत्ता फ़ोटो।
pexels|मुफ़्त फ़ोटो और वीडियो।
giphy|GIF और स्टिकर।
cloudflare-stream|वीडियो अपलोड, एन्कोडिंग और प्लेबैक।
cloudflare-images|चित्र रखना और आकार बदलना।
bunny|CDN, स्टोरेज और वीडियो।
tmdb|फ़िल्मों और टीवी शो का डेटा।
google-analytics|विज़िट और इवेंट (GA4)।
plausible|निजता का ध्यान रखने वाले वेब आँकड़े।
posthog|उत्पाद विश्लेषण, फ़ीचर फ़्लैग और रीप्ले।
mixpanel|उत्पाद विश्लेषण।
amplitude|उत्पाद विश्लेषण।
segment|इवेंट इकट्ठा करके दूसरे टूल को भेजता है।
sentry|त्रुटियों की निगरानी।
better-stack|लॉग और साइट चालू होने की निगरानी।
umami|सरल, निजी आँकड़े।
fathom|निजता पहले रखने वाले आँकड़े।
github|रिपॉज़िटरी, इश्यू और रिलीज़।
gitlab|रिपॉज़िटरी, इश्यू और पाइपलाइन।
vercel|Vercel पर डिप्लॉय और प्रोजेक्ट।
netlify|Netlify पर साइट और बिल्ड।
cloudflare-api|आपका अपना Cloudflare खाता: DNS, Workers AI और बहुत कुछ।
algolia|आपकी सामग्री में तेज़ खोज।
meilisearch|ओपन सोर्स खोज इंजन।
typesense|वर्तनी की गलती सहने वाली ओपन सोर्स खोज।
browserless|बिना स्क्रीन वाले ब्राउज़र: स्क्रीनशॉट, PDF, डेटा निकालना।
scrapingbee|प्रॉक्सी से वेब डेटा निकालना।
firecrawl|वेबसाइट को AI के लिए साफ़ टेक्स्ट में बदलता है।
apify|तैयार स्क्रैपर और ऑटोमेशन।
serpapi|खोज इंजन के नतीजे JSON में।
exa|AI के लिए बनी वेब खोज।
tavily|AI एजेंट के लिए खोज API।
turnstile|फ़ॉर्म के लिए मुफ़्त, निजी बॉट जाँच।
hcaptcha|फ़ॉर्म के लिए बॉट जाँच।
recaptcha|Google की बॉट जाँच।
google-login|आपका अपना Google OAuth क्लाइंट: आपके ऐप का नाम, BitPull पेज नहीं।
github-login|आपका अपना GitHub OAuth ऐप: आपके ऐप का नाम, BitPull पेज नहीं।
deepl|उच्च गुणवत्ता अनुवाद।
google-translate|100 से ज़्यादा भाषाओं में अनुवाद।
exchangerate-api|मुद्रा विनिमय दरें।
alpha-vantage|शेयर, विदेशी मुद्रा और क्रिप्टो की कीमतें।
coingecko|क्रिप्टो की कीमतें और बाज़ार डेटा।
finnhub|शेयर बाज़ार का ताज़ा डेटा और समाचार।
newsapi|कई स्रोतों की सुर्खियाँ।
hunter|ईमेल पते खोजें और जाँचें।
zerobounce|ईमेल पतों की जाँच।
lob|डाक से पत्र और पोस्टकार्ड भेजें।
docusign|इलेक्ट्रॉनिक हस्ताक्षर।
pdfmonkey|टेम्पलेट से PDF।
figma|डिज़ाइन और फ़्रेम: कॉपी करने के लिए लेआउट, रंग, फ़ॉन्ट और टेक्स्ट।
zapier|Google Docs, Drive, Sheets और Zapier में आपके चालू किए हज़ारों ऐप।
canva|डिज़ाइन और ब्रांड किट: रंग, फ़ॉन्ट, टेक्स्ट।
context7|लाइब्रेरी और फ़्रेमवर्क के ताज़ा दस्तावेज़।
deepwiki|सार्वजनिक GitHub रिपॉज़िटरी की व्याख्या।
cloudflare-docs|Cloudflare के दस्तावेज़ (Workers, D1, R2…)।
google-drive|आपके चुने दस्तावेज़, शीट, स्लाइड और फ़ाइलें, टेक्स्ट के रूप में।
astro-docs|Astro के दस्तावेज़।
stripe+|उत्पाद, कीमतें और Stripe के दस्तावेज़।
supabase+|आपके प्रोजेक्ट की तालिकाएँ और संरचना।
hubspot+|संपर्क, कंपनियाँ और सौदे।
notion+|पेज, डेटाबेस और नोट: विवरण, टेक्स्ट, मेनू, मूल्य सूची।
airtable+|बेस और तालिकाएँ: दिखाने के लिए उत्पाद, कीमतें, सूचियाँ।
asana+|काम, प्रोजेक्ट और उनके नोट।
linear+|इश्यू, प्रोजेक्ट और विवरण: आगे क्या बनाना है।
jira+|Jira इश्यू और Confluence पेज।
monday+|बोर्ड, आइटम और अपडेट।
sentry+|आपके ऐप की त्रुटियाँ और वे कहाँ होती हैं।
github+|रिपॉज़िटरी, फ़ाइलें, इश्यू और पुल रिक्वेस्ट।
vercel+|प्रोजेक्ट, डिप्लॉय और उनके लॉग।`,
  es: `stripe|Pagos en línea, suscripciones y facturas.
paypal|Pago con PayPal, tarjetas y Paga después.
paddle|Vendedor oficial para software y suscripciones.
lemonsqueezy|Vende productos digitales y suscripciones, con impuestos resueltos.
mollie|Pagos europeos: tarjetas, iDEAL, Bancontact, SEPA.
square|Pagos, punto de venta y cobro en línea.
adyen|Pagos para grandes empresas en muchos países.
braintree|Pagos con tarjeta y monedero de PayPal.
razorpay|Pagos en India: UPI, tarjetas, banca en línea.
mercadopago|Pagos en América Latina.
gocardless|Domiciliación y pagos bancarios.
coinbase-commerce|Acepta pagos en criptomonedas.
satispay|Pagos móviles en Italia y Europa.
klarna|Compra ahora, paga después.
revolut-pay|Pagos en línea de Revolut Business.
supabase|Base de datos Postgres, acceso y archivos.
firebase|Firestore, acceso y mensajes de Google.
neon|Postgres sin servidor que gestionar.
planetscale|MySQL y Postgres sin servidor que gestionar.
turso|Bases de datos SQLite cerca del usuario (libSQL).
upstash-redis|Redis sin servidor para caché, contadores y colas.
upstash-qstash|Tareas programadas y diferidas por HTTP.
convex|Base de datos reactiva con funciones.
appwrite|Backend de código abierto: datos, acceso, archivos.
hasura|GraphQL al instante sobre tus bases de datos.
nhost|Postgres, GraphQL, acceso y archivos.
pocketbase|Backend de código abierto en un solo archivo.
aws-s3|Almacenamiento de archivos en AWS.
backblaze-b2|Almacenamiento de archivos económico.
clerk|Acceso y gestión de usuarios.
auth0|Acceso para apps de empresa (Okta).
openai|Modelos GPT, imágenes, voz y embeddings.
anthropic|Modelos Claude.
google-gemini|Modelos Gemini para texto, imágenes y vídeo.
mistral|Modelos europeos abiertos y comerciales.
groq|Modelos abiertos muy rápidos.
together|Modelos abiertos en la nube.
fireworks|Modelos abiertos con respuesta rápida.
replicate|Modelos de imagen, vídeo y audio.
huggingface|Miles de modelos abiertos para usar.
cohere|Modelos para buscar, reordenar y chatear.
perplexity|Respuestas con búsqueda web y fuentes.
deepseek|Modelos económicos de razonamiento y chat.
xai|Modelos Grok.
openrouter|Cientos de modelos con una sola clave.
elevenlabs|Voces naturales y habla.
stability|Creación y edición de imágenes.
deepgram|De voz a texto y agentes de voz.
assemblyai|Transcripción y comprensión de audio.
pinecone|Base de datos vectorial para búsqueda con IA.
resend|Correo desde tu propio dominio.
sendgrid|Envío de correo, de Twilio.
mailgun|Envío y recepción de correo.
postmark|Correo transaccional rápido.
brevo|Correo, SMS y marketing (antes Sendinblue).
mailersend|Correo transaccional y SMS.
loops|Correo para SaaS: producto y marketing.
amazon-ses|Correo económico en AWS.
twilio|SMS, voz y WhatsApp.
vonage|API de SMS, voz y mensajes.
plivo|SMS y voz.
telegram-bot|Envía y recibe mensajes de Telegram con un bot.
whatsapp-cloud|Mensajes de WhatsApp Business de Meta.
slack-webhook|Publica mensajes en un canal de Slack.
slack-bot|Una app de Slack que publica y responde.
zoom|Crea reuniones y lee grabaciones (con tu app Server-to-Server OAuth).
box|Archivos y carpetas en Box (con tu app y sus credenciales).
discord-webhook|Publica mensajes en un canal de Discord.
discord-bot|Un bot de Discord con comandos de barra.
teams-webhook|Publica mensajes en un canal de Teams.
pusher|Actualizaciones en tiempo real en el navegador.
ably|Mensajes y presencia en tiempo real.
onesignal|Notificaciones push, correo y SMS.
google-maps|Mapas, lugares, rutas y coordenadas.
mapbox|Mapas a medida, coordenadas e indicaciones.
here|Mapas, rutas y coordenadas.
tomtom|Mapas, tráfico y rutas.
opencage|Coordenadas en todo el mundo.
geoapify|Mapas, lugares y rutas sobre OpenStreetMap.
locationiq|Coordenadas y mapas a bajo coste.
what3words|Direcciones de tres palabras.
radar|Zonas geográficas, coordenadas y direcciones sugeridas.
openweather|Tiempo actual y previsiones.
weatherapi|Tiempo, previsiones y astronomía.
tomorrow-io|Datos del tiempo muy locales.
ipinfo|País y ciudad a partir de una IP.
ipgeolocation|Ubicación, zona horaria y moneda por IP.
hubspot|CRM: contactos, negocios y formularios.
mailchimp|Boletines y audiencias.
salesforce|El CRM más grande.
pipedrive|CRM para seguir las ventas.
zoho-crm|El CRM de la suite Zoho.
activecampaign|Marketing por correo automático y CRM.
klaviyo|Correo y SMS para tiendas en línea.
kit|Boletines para creadores.
customer-io|Mensajes según lo que hacen los usuarios.
intercom|Mensajes y atención al cliente.
zendesk|Soporte y tickets.
freshdesk|Soporte y tickets.
crisp|Chat en vivo y bandeja compartida.
attio|CRM flexible.
close|CRM para equipos de ventas.
beehiiv|Plataforma de boletines.
shopify|Tienda en línea: productos, carrito y pedidos.
woocommerce|Tiendas de WordPress.
bigcommerce|Plataforma de tiendas en línea.
gumroad|Vende productos digitales fácilmente.
ecwid|Tienda para añadir a cualquier sitio.
printful|Impresión bajo demanda y dropshipping.
printify|Impresión bajo demanda.
shippo|Etiquetas y tarifas de envío.
easypost|Envíos con muchos transportistas.
sendcloud|Envíos para tiendas europeas.
snipcart|Carrito para añadir a cualquier sitio.
etsy|Los anuncios de tu tienda de Etsy.
medusa|Backend de comercio de código abierto.
swell|Comercio sin interfaz fija.
notion|Páginas y bases de datos como contenido de tu app.
airtable|Tablas y bases de datos para tus datos.
google-sheets|Lee y escribe una hoja de cálculo.
google-calendar|Lee y añade eventos del calendario.
calendly|Enlaces de reserva y citas.
cal-com|Agenda de citas de código abierto.
trello|Tableros, listas y tarjetas.
asana|Tareas y proyectos.
linear|Incidencias para equipos de producto.
jira|Incidencias y proyectos de Atlassian.
clickup|Tareas, documentos y objetivos.
monday|Tableros de trabajo.
todoist|Listas de tareas.
typeform|Formularios y encuestas.
tally|Formularios gratuitos.
zapier-webhook|Inicia un Zap desde tu app.
make-webhook|Inicia un escenario de Make desde tu app.
n8n-webhook|Inicia un flujo de n8n desde tu app.
x|Lee y publica en X.
meta-graph|Páginas de Facebook: publicaciones y mensajes.
instagram|Muestra tus publicaciones y publica fotos y vídeos.
linkedin|Comparte publicaciones en LinkedIn.
youtube|Vídeos, canales y listas.
tiktok|Inserta y publica vídeos de TikTok.
pinterest|Pines y tableros.
reddit|Publicaciones y comentarios de Reddit.
bluesky|Publica en Bluesky.
mastodon|Publica en un servidor de Mastodon.
twitch|Directos, canales y clips.
spotify|Catálogo de música, listas y reproductores.
cloudinary|Subida, ajuste y entrega de imágenes y vídeo.
imagekit|CDN y transformaciones de imágenes.
uploadcare|Subida de archivos y CDN de imágenes.
mux|Alojamiento y streaming de vídeo.
vimeo|Alojamiento y reproductores de vídeo.
unsplash|Fotos gratuitas de alta calidad.
pexels|Fotos y vídeos gratuitos.
giphy|GIF y pegatinas.
cloudflare-stream|Subida, codificación y reproducción de vídeo.
cloudflare-images|Almacenamiento y ajuste de imágenes.
bunny|CDN, almacenamiento y vídeo.
tmdb|Datos de películas y series.
google-analytics|Visitas y eventos (GA4).
plausible|Analítica web que respeta la privacidad.
posthog|Analítica de producto, activación por fases y grabaciones.
mixpanel|Analítica de producto.
amplitude|Analítica de producto.
segment|Recoge eventos y los envía a otras herramientas.
sentry|Seguimiento de errores.
better-stack|Registros y control de disponibilidad.
umami|Analítica sencilla y privada.
fathom|Analítica con la privacidad primero.
github|Repositorios, incidencias y versiones.
gitlab|Repositorios, incidencias y pipelines.
vercel|Despliegues y proyectos en Vercel.
netlify|Sitios y compilaciones en Netlify.
cloudflare-api|Tu propia cuenta de Cloudflare: DNS, Workers AI y más.
algolia|Búsqueda rápida en tu contenido.
meilisearch|Motor de búsqueda de código abierto.
typesense|Búsqueda de código abierto que tolera erratas.
browserless|Navegadores sin pantalla: capturas, PDF, extracción.
scrapingbee|Extracción de datos web con proxies.
firecrawl|Convierte sitios web en texto limpio para la IA.
apify|Extractores y automatizaciones listos para usar.
serpapi|Resultados de buscadores en JSON.
exa|Búsqueda web hecha para la IA.
tavily|API de búsqueda para agentes de IA.
turnstile|Control antibots gratuito y privado para formularios.
hcaptcha|Control antibots para formularios.
recaptcha|El control antibots de Google.
google-login|Tu propio cliente OAuth de Google: el nombre de tu app, sin página de BitPull.
github-login|Tu propia app OAuth de GitHub: el nombre de tu app, sin página de BitPull.
deepl|Traducción de alta calidad.
google-translate|Traducción en más de 100 idiomas.
exchangerate-api|Tipos de cambio.
alpha-vantage|Precios de acciones, divisas y criptomonedas.
coingecko|Precios y datos de mercado de criptomonedas.
finnhub|Datos y noticias de bolsa en tiempo real.
newsapi|Titulares de muchas fuentes.
hunter|Encuentra y verifica correos electrónicos.
zerobounce|Validación de correos electrónicos.
lob|Envía cartas y postales por correo.
docusign|Firmas electrónicas.
pdfmonkey|PDF a partir de plantillas.
figma|Diseños y marcos: maquetación, colores, fuentes y textos para copiar.
zapier|Google Docs, Drive, Sheets y miles de apps que actives en Zapier.
canva|Diseños y kits de marca: colores, fuentes, textos.
context7|Documentación al día de bibliotecas y frameworks.
deepwiki|Explicaciones de repositorios públicos de GitHub.
cloudflare-docs|La documentación de Cloudflare (Workers, D1, R2…).
google-drive|Documentos, hojas, presentaciones y archivos que elijas, leídos como texto.
astro-docs|La documentación de Astro.
stripe+|Productos, precios y la documentación de Stripe.
supabase+|Las tablas y el esquema de tus proyectos.
hubspot+|Contactos, empresas y negocios.
notion+|Páginas, bases de datos y notas: briefs, textos, menús, precios.
airtable+|Bases y tablas: productos, precios, listas para mostrar.
asana+|Tareas, proyectos y sus notas.
linear+|Incidencias, proyectos y descripciones: qué construir después.
jira+|Incidencias de Jira y páginas de Confluence.
monday+|Tableros, elementos y novedades.
sentry+|Los errores de tus apps y dónde ocurren.
github+|Repositorios, archivos, incidencias y pull requests.
vercel+|Proyectos, despliegues y sus registros.`,
  ar: `stripe|مدفوعات عبر الإنترنت واشتراكات وفواتير.
paypal|دفع عبر PayPal والبطاقات والدفع لاحقًا.
paddle|بائع رسمي للبرامج والاشتراكات.
lemonsqueezy|بع منتجات رقمية واشتراكات مع معالجة الضرائب.
mollie|مدفوعات أوروبية: بطاقات وiDEAL وBancontact وSEPA.
square|مدفوعات ونقاط بيع ودفع عبر الإنترنت.
adyen|مدفوعات للشركات الكبيرة في دول كثيرة.
braintree|مدفوعات البطاقات والمحافظ من PayPal.
razorpay|مدفوعات في الهند: UPI والبطاقات والخدمات المصرفية.
mercadopago|مدفوعات في أمريكا اللاتينية.
gocardless|الخصم المباشر والمدفوعات المصرفية.
coinbase-commerce|قبول المدفوعات بالعملات المشفرة.
satispay|الدفع بالهاتف في إيطاليا وأوروبا.
klarna|اشترِ الآن وادفع لاحقًا.
revolut-pay|مدفوعات Revolut Business عبر الإنترنت.
supabase|قاعدة بيانات Postgres وتسجيل دخول وملفات.
firebase|Firestore وتسجيل الدخول والرسائل من Google.
neon|Postgres دون إدارة خادم.
planetscale|MySQL وPostgres دون إدارة خادم.
turso|قواعد SQLite قريبة من المستخدم (libSQL).
upstash-redis|Redis دون خادم للذاكرة المؤقتة والعدادات والطوابير.
upstash-qstash|مهام مجدولة ومؤجلة عبر HTTP.
convex|قاعدة بيانات تفاعلية مع دوال.
appwrite|واجهة خلفية مفتوحة المصدر: بيانات ودخول وملفات.
hasura|GraphQL فوري فوق قواعد بياناتك.
nhost|Postgres وGraphQL وتسجيل دخول وملفات.
pocketbase|واجهة خلفية مفتوحة المصدر في ملف واحد.
aws-s3|تخزين الملفات على AWS.
backblaze-b2|تخزين ملفات منخفض التكلفة.
clerk|تسجيل الدخول وإدارة المستخدمين.
auth0|تسجيل الدخول لتطبيقات الشركات (Okta).
openai|نماذج GPT والصور والصوت والتضمينات.
anthropic|نماذج Claude.
google-gemini|نماذج Gemini للنصوص والصور والفيديو.
mistral|نماذج أوروبية مفتوحة وتجارية.
groq|نماذج مفتوحة سريعة جدًا.
together|نماذج مفتوحة في السحابة.
fireworks|نماذج مفتوحة سريعة الإجابة.
replicate|تشغيل نماذج الصور والفيديو والصوت.
huggingface|آلاف النماذج المفتوحة الجاهزة للاستخدام.
cohere|نماذج للبحث وإعادة الترتيب والمحادثة.
perplexity|إجابات مع بحث في الويب ومصادر.
deepseek|نماذج منخفضة التكلفة للتفكير والمحادثة.
xai|نماذج Grok.
openrouter|مئات النماذج بمفتاح واحد.
elevenlabs|أصوات طبيعية وكلام.
stability|إنشاء الصور وتعديلها.
deepgram|تحويل الكلام إلى نص ووكلاء صوتيون.
assemblyai|تفريغ الصوت وفهمه.
pinecone|قاعدة بيانات متجهية للبحث بالذكاء الاصطناعي.
resend|بريد من نطاقك الخاص.
sendgrid|إرسال البريد من Twilio.
mailgun|إرسال البريد واستقباله.
postmark|بريد معاملات سريع.
brevo|بريد ورسائل قصيرة وتسويق (Sendinblue سابقًا).
mailersend|بريد معاملات ورسائل قصيرة.
loops|بريد لخدمات SaaS: المنتج والتسويق.
amazon-ses|بريد منخفض التكلفة على AWS.
twilio|رسائل قصيرة ومكالمات وWhatsApp.
vonage|واجهات برمجية للرسائل والمكالمات.
plivo|رسائل قصيرة ومكالمات.
telegram-bot|إرسال رسائل Telegram واستقبالها عبر بوت.
whatsapp-cloud|رسائل WhatsApp Business من Meta.
slack-webhook|نشر رسائل في قناة Slack.
slack-bot|تطبيق Slack ينشر ويجيب.
zoom|ينشئ اجتماعات ويقرأ التسجيلات (بتطبيق Server-to-Server OAuth الخاص بك).
box|ملفات ومجلدات في Box (بتطبيقك وبيانات اعتماده).
discord-webhook|نشر رسائل في قناة Discord.
discord-bot|بوت Discord بأوامر مائلة.
teams-webhook|نشر رسائل في قناة Teams.
pusher|تحديثات فورية في المتصفح.
ably|رسائل وحضور في الوقت الفعلي.
onesignal|إشعارات فورية وبريد ورسائل قصيرة.
google-maps|خرائط وأماكن ومسارات وإحداثيات.
mapbox|خرائط مخصصة وإحداثيات واتجاهات.
here|خرائط ومسارات وإحداثيات.
tomtom|خرائط وحركة مرور ومسارات.
opencage|إحداثيات في جميع أنحاء العالم.
geoapify|خرائط وأماكن ومسارات على OpenStreetMap.
locationiq|إحداثيات وخرائط منخفضة التكلفة.
what3words|عناوين من ثلاث كلمات.
radar|نطاقات جغرافية وإحداثيات واقتراح العناوين.
openweather|الطقس الآن والتوقعات.
weatherapi|الطقس والتوقعات والفلك.
tomorrow-io|بيانات طقس محلية جدًا.
ipinfo|البلد والمدينة من عنوان IP.
ipgeolocation|الموقع والمنطقة الزمنية والعملة من IP.
hubspot|إدارة علاقات العملاء: جهات اتصال وصفقات ونماذج.
mailchimp|نشرات بريدية وجماهير.
salesforce|أكبر نظام لإدارة علاقات العملاء.
pipedrive|إدارة العملاء ومراحل المبيعات.
zoho-crm|إدارة العملاء ضمن مجموعة Zoho.
activecampaign|تسويق بريدي تلقائي وإدارة عملاء.
klaviyo|بريد ورسائل قصيرة للمتاجر الإلكترونية.
kit|نشرات بريدية لصناع المحتوى.
customer-io|رسائل بحسب ما يفعله المستخدمون.
intercom|رسائل العملاء والدعم.
zendesk|مكتب مساعدة وتذاكر.
freshdesk|مكتب مساعدة وتذاكر.
crisp|محادثة مباشرة وبريد مشترك.
attio|إدارة عملاء مرنة.
close|إدارة عملاء لفرق المبيعات.
beehiiv|منصة نشرات بريدية.
shopify|متجر إلكتروني: منتجات وسلة وطلبات.
woocommerce|متاجر WordPress.
bigcommerce|منصة متاجر إلكترونية.
gumroad|بيع المنتجات الرقمية ببساطة.
ecwid|متجر تضيفه إلى أي موقع.
printful|طباعة عند الطلب وشحن مباشر.
printify|طباعة عند الطلب.
shippo|ملصقات الشحن وأسعاره.
easypost|شحن مع شركات كثيرة.
sendcloud|شحن للمتاجر الأوروبية.
snipcart|سلة تضيفها إلى أي موقع.
etsy|منتجات متجرك على Etsy.
medusa|واجهة خلفية مفتوحة المصدر للمتاجر.
swell|تجارة دون واجهة ثابتة.
notion|صفحات وقواعد بيانات كمحتوى لتطبيقك.
airtable|جداول وقاعدة بيانات لبياناتك.
google-sheets|قراءة جدول بيانات والكتابة فيه.
google-calendar|قراءة أحداث التقويم وإضافتها.
calendly|روابط حجز ومواعيد.
cal-com|جدولة مواعيد مفتوحة المصدر.
trello|لوحات وقوائم وبطاقات.
asana|مهام ومشاريع.
linear|مسائل لفرق المنتجات.
jira|مسائل ومشاريع من Atlassian.
clickup|مهام ومستندات وأهداف.
monday|لوحات عمل.
todoist|قوائم مهام.
typeform|نماذج واستطلاعات.
tally|نماذج مجانية.
zapier-webhook|تشغيل Zap من تطبيقك.
make-webhook|تشغيل سيناريو Make من تطبيقك.
n8n-webhook|تشغيل سير عمل n8n من تطبيقك.
x|قراءة المنشورات ونشرها على X.
meta-graph|صفحات Facebook: منشورات ورسائل.
instagram|عرض منشوراتك ونشر الصور والفيديو.
linkedin|مشاركة المنشورات على LinkedIn.
youtube|فيديوهات وقنوات وقوائم تشغيل.
tiktok|تضمين فيديوهات TikTok ونشرها.
pinterest|دبابيس ولوحات.
reddit|منشورات Reddit وتعليقاته.
bluesky|النشر على Bluesky.
mastodon|النشر على خادم Mastodon.
twitch|بث وقنوات ومقاطع.
spotify|فهرس موسيقى وقوائم تشغيل ومشغلات.
cloudinary|رفع الصور والفيديو وتغيير حجمها وتوصيلها.
imagekit|شبكة توصيل للصور ومعالجتها.
uploadcare|رفع الملفات وشبكة توصيل للصور.
mux|استضافة الفيديو وبثه.
vimeo|استضافة الفيديو ومشغلاته.
unsplash|صور مجانية عالية الجودة.
pexels|صور وفيديوهات مجانية.
giphy|صور متحركة وملصقات.
cloudflare-stream|رفع الفيديو وترميزه وتشغيله.
cloudflare-images|تخزين الصور وتغيير حجمها.
bunny|شبكة توصيل وتخزين وفيديو.
tmdb|بيانات الأفلام والمسلسلات.
google-analytics|الزيارات والأحداث (GA4).
plausible|إحصاءات ويب تحترم الخصوصية.
posthog|تحليل المنتج وتفعيل الميزات والتسجيلات.
mixpanel|تحليل المنتج.
amplitude|تحليل المنتج.
segment|يجمع الأحداث ويرسلها إلى أدوات أخرى.
sentry|تتبع الأخطاء.
better-stack|السجلات ومراقبة التوفر.
umami|إحصاءات بسيطة وخاصة.
fathom|إحصاءات تضع الخصوصية أولًا.
github|مستودعات ومسائل وإصدارات.
gitlab|مستودعات ومسائل وخطوط عمل.
vercel|عمليات النشر والمشاريع على Vercel.
netlify|مواقع وعمليات بناء على Netlify.
cloudflare-api|حسابك الخاص على Cloudflare: DNS وWorkers AI والمزيد.
algolia|بحث سريع في محتواك.
meilisearch|محرك بحث مفتوح المصدر.
typesense|بحث مفتوح المصدر يتسامح مع الأخطاء الإملائية.
browserless|متصفحات دون شاشة: لقطات وPDF وجمع بيانات.
scrapingbee|جمع بيانات الويب عبر وكلاء.
firecrawl|يحول المواقع إلى نص نظيف للذكاء الاصطناعي.
apify|أدوات جمع وأتمتة جاهزة.
serpapi|نتائج محركات البحث بصيغة JSON.
exa|بحث ويب مصمم للذكاء الاصطناعي.
tavily|واجهة بحث لوكلاء الذكاء الاصطناعي.
turnstile|تحقق مجاني وخاص من الروبوتات للنماذج.
hcaptcha|تحقق من الروبوتات للنماذج.
recaptcha|تحقق Google من الروبوتات.
google-login|عميل Google OAuth الخاص بك: اسم تطبيقك دون صفحة BitPull.
github-login|تطبيق GitHub OAuth الخاص بك: اسم تطبيقك دون صفحة BitPull.
deepl|ترجمة عالية الجودة.
google-translate|ترجمة إلى أكثر من 100 لغة.
exchangerate-api|أسعار صرف العملات.
alpha-vantage|أسعار الأسهم والعملات والعملات المشفرة.
coingecko|أسعار العملات المشفرة وبيانات السوق.
finnhub|بيانات الأسهم وأخبارها لحظيًا.
newsapi|عناوين أخبار من مصادر كثيرة.
hunter|العثور على عناوين البريد والتحقق منها.
zerobounce|التحقق من عناوين البريد.
lob|إرسال الرسائل والبطاقات بالبريد.
docusign|توقيعات إلكترونية.
pdfmonkey|ملفات PDF من قوالب.
figma|تصاميم وإطارات: تخطيط وألوان وخطوط ونصوص للنسخ.
zapier|Google Docs وDrive وSheets وآلاف التطبيقات التي تفعّلها في Zapier.
canva|تصاميم وهوية علامتك: ألوان وخطوط ونصوص.
context7|توثيق محدّث للمكتبات وأطر العمل.
deepwiki|شرح مستودعات GitHub العامة.
cloudflare-docs|توثيق Cloudflare (Workers وD1 وR2…).
google-drive|مستندات وجداول وعروض وملفات تختارها، تُقرأ كنص.
astro-docs|توثيق Astro.
stripe+|المنتجات والأسعار وتوثيق Stripe.
supabase+|جداول مشاريعك وبنيتها.
hubspot+|جهات اتصال وشركات وصفقات.
notion+|صفحات وقواعد بيانات وملاحظات: ملخصات ونصوص وقوائم وأسعار.
airtable+|قواعد وجداول: منتجات وأسعار وقوائم للعرض.
asana+|مهام ومشاريع وملاحظاتها.
linear+|مسائل ومشاريع وأوصافها: ما الذي يُبنى بعد ذلك.
jira+|مسائل Jira وصفحات Confluence.
monday+|لوحات وعناصر وتحديثات.
sentry+|أخطاء تطبيقاتك ومكان حدوثها.
github+|مستودعات وملفات ومسائل وطلبات سحب.
vercel+|مشاريع وعمليات نشر وسجلاتها.`,
  fr: `stripe|Paiements en ligne, abonnements et factures.
paypal|Paiement avec PayPal, cartes et Payer plus tard.
paddle|Vendeur officiel pour logiciels et abonnements.
lemonsqueezy|Vendez produits numériques et abonnements, taxes gérées.
mollie|Paiements européens : cartes, iDEAL, Bancontact, SEPA.
square|Paiements, caisse en magasin et en ligne.
adyen|Paiements pour grandes entreprises dans de nombreux pays.
braintree|Paiements par carte et portefeuille de PayPal.
razorpay|Paiements en Inde : UPI, cartes, banque en ligne.
mercadopago|Paiements en Amérique latine.
gocardless|Prélèvements et paiements bancaires.
coinbase-commerce|Acceptez les paiements en cryptomonnaies.
satispay|Paiements mobiles en Italie et en Europe.
klarna|Achetez maintenant, payez plus tard.
revolut-pay|Paiements en ligne de Revolut Business.
supabase|Base de données Postgres, connexion et fichiers.
firebase|Firestore, connexion et messagerie de Google.
neon|Postgres sans serveur à gérer.
planetscale|MySQL et Postgres sans serveur à gérer.
turso|Bases SQLite proches des utilisateurs (libSQL).
upstash-redis|Redis sans serveur pour caches, compteurs et files.
upstash-qstash|Tâches programmées et différées par HTTP.
convex|Base de données réactive avec fonctions.
appwrite|Backend open source : données, connexion, fichiers.
hasura|GraphQL immédiat sur vos bases de données.
nhost|Postgres, GraphQL, connexion et fichiers.
pocketbase|Backend open source en un seul fichier.
aws-s3|Stockage de fichiers sur AWS.
backblaze-b2|Stockage de fichiers à bas prix.
clerk|Connexion et gestion des utilisateurs.
auth0|Connexion pour applications d'entreprise (Okta).
openai|Modèles GPT, images, voix et embeddings.
anthropic|Modèles Claude.
google-gemini|Modèles Gemini pour texte, images et vidéo.
mistral|Modèles européens ouverts et commerciaux.
groq|Modèles ouverts très rapides.
together|Modèles ouverts dans le cloud.
fireworks|Modèles ouverts aux réponses rapides.
replicate|Modèles d'image, de vidéo et d'audio.
huggingface|Des milliers de modèles ouverts à utiliser.
cohere|Modèles pour chercher, reclasser et discuter.
perplexity|Réponses avec recherche web et sources.
deepseek|Modèles économiques de raisonnement et de chat.
xai|Modèles Grok.
openrouter|Des centaines de modèles avec une seule clé.
elevenlabs|Voix naturelles et parole.
stability|Création et retouche d'images.
deepgram|Voix en texte et agents vocaux.
assemblyai|Transcription et compréhension de l'audio.
pinecone|Base vectorielle pour la recherche par IA.
resend|E-mails depuis votre propre domaine.
sendgrid|Envoi d'e-mails, par Twilio.
mailgun|Envoi et réception d'e-mails.
postmark|E-mails transactionnels rapides.
brevo|E-mail, SMS et marketing (ex-Sendinblue).
mailersend|E-mails transactionnels et SMS.
loops|E-mails pour SaaS : produit et marketing.
amazon-ses|E-mails à bas prix sur AWS.
twilio|SMS, voix et WhatsApp.
vonage|API de SMS, voix et messagerie.
plivo|SMS et voix.
telegram-bot|Envoyez et recevez des messages Telegram avec un bot.
whatsapp-cloud|Messages WhatsApp Business de Meta.
slack-webhook|Publiez des messages dans un canal Slack.
slack-bot|Une application Slack qui publie et répond.
zoom|Crée des réunions et lit les enregistrements (avec votre app Server-to-Server OAuth).
box|Fichiers et dossiers dans Box (avec votre application et ses identifiants).
discord-webhook|Publiez des messages dans un salon Discord.
discord-bot|Un bot Discord avec commandes slash.
teams-webhook|Publiez des messages dans un canal Teams.
pusher|Mises à jour en temps réel dans le navigateur.
ably|Messages et présence en temps réel.
onesignal|Notifications push, e-mail et SMS.
google-maps|Cartes, lieux, itinéraires et coordonnées.
mapbox|Cartes sur mesure, coordonnées et itinéraires.
here|Cartes, itinéraires et coordonnées.
tomtom|Cartes, trafic et itinéraires.
opencage|Coordonnées dans le monde entier.
geoapify|Cartes, lieux et itinéraires sur OpenStreetMap.
locationiq|Coordonnées et cartes à bas prix.
what3words|Adresses en trois mots.
radar|Zones géographiques, coordonnées et adresses suggérées.
openweather|Météo actuelle et prévisions.
weatherapi|Météo, prévisions et astronomie.
tomorrow-io|Données météo très locales.
ipinfo|Pays et ville à partir d'une adresse IP.
ipgeolocation|Position, fuseau horaire et devise selon l'IP.
hubspot|CRM : contacts, affaires et formulaires.
mailchimp|Newsletters et audiences.
salesforce|Le plus grand CRM.
pipedrive|CRM pour suivre les ventes.
zoho-crm|Le CRM de la suite Zoho.
activecampaign|Marketing par e-mail automatisé et CRM.
klaviyo|E-mail et SMS pour boutiques en ligne.
kit|Newsletters pour créateurs.
customer-io|Messages selon ce que font les utilisateurs.
intercom|Messagerie et assistance client.
zendesk|Assistance et tickets.
freshdesk|Assistance et tickets.
crisp|Chat en direct et boîte partagée.
attio|CRM flexible.
close|CRM pour équipes commerciales.
beehiiv|Plateforme de newsletters.
shopify|Boutique en ligne : produits, panier et commandes.
woocommerce|Boutiques WordPress.
bigcommerce|Plateforme de boutiques en ligne.
gumroad|Vendez des produits numériques simplement.
ecwid|Boutique à ajouter à n'importe quel site.
printful|Impression à la demande et dropshipping.
printify|Impression à la demande.
shippo|Étiquettes et tarifs d'expédition.
easypost|Expédition avec de nombreux transporteurs.
sendcloud|Expédition pour boutiques européennes.
snipcart|Panier à ajouter à n'importe quel site.
etsy|Les annonces de votre boutique Etsy.
medusa|Backend de commerce open source.
swell|Commerce sans interface imposée.
notion|Pages et bases de données comme contenu de votre application.
airtable|Tableaux et base de données pour vos données.
google-sheets|Lisez et écrivez une feuille de calcul.
google-calendar|Lisez et ajoutez des événements d'agenda.
calendly|Liens de réservation et rendez-vous.
cal-com|Prise de rendez-vous open source.
trello|Tableaux, listes et cartes.
asana|Tâches et projets.
linear|Tickets pour équipes produit.
jira|Tickets et projets d'Atlassian.
clickup|Tâches, documents et objectifs.
monday|Tableaux de travail.
todoist|Listes de tâches.
typeform|Formulaires et sondages.
tally|Formulaires gratuits.
zapier-webhook|Lancez un Zap depuis votre application.
make-webhook|Lancez un scénario Make depuis votre application.
n8n-webhook|Lancez un workflow n8n depuis votre application.
x|Lisez et publiez sur X.
meta-graph|Pages Facebook : publications et messages.
instagram|Affichez vos publications et publiez photos et vidéos.
linkedin|Partagez des publications sur LinkedIn.
youtube|Vidéos, chaînes et playlists.
tiktok|Intégrez et publiez des vidéos TikTok.
pinterest|Épingles et tableaux.
reddit|Publications et commentaires de Reddit.
bluesky|Publiez sur Bluesky.
mastodon|Publiez sur un serveur Mastodon.
twitch|Directs, chaînes et clips.
spotify|Catalogue musical, playlists et lecteurs.
cloudinary|Envoi, redimensionnement et diffusion d'images et de vidéos.
imagekit|CDN et transformations d'images.
uploadcare|Envoi de fichiers et CDN d'images.
mux|Hébergement et diffusion de vidéos.
vimeo|Hébergement et lecteurs vidéo.
unsplash|Photos gratuites de haute qualité.
pexels|Photos et vidéos gratuites.
giphy|GIF et autocollants.
cloudflare-stream|Envoi, encodage et lecture de vidéos.
cloudflare-images|Stockage et redimensionnement d'images.
bunny|CDN, stockage et vidéo.
tmdb|Données sur les films et séries.
google-analytics|Visites et événements (GA4).
plausible|Statistiques web respectueuses de la vie privée.
posthog|Analyse produit, activation progressive et enregistrements.
mixpanel|Analyse produit.
amplitude|Analyse produit.
segment|Collecte les événements et les envoie à d'autres outils.
sentry|Suivi des erreurs.
better-stack|Journaux et surveillance de disponibilité.
umami|Statistiques simples et privées.
fathom|Statistiques, la vie privée d'abord.
github|Dépôts, tickets et versions.
gitlab|Dépôts, tickets et pipelines.
vercel|Déploiements et projets sur Vercel.
netlify|Sites et builds sur Netlify.
cloudflare-api|Votre propre compte Cloudflare : DNS, Workers AI et plus.
algolia|Recherche rapide dans votre contenu.
meilisearch|Moteur de recherche open source.
typesense|Recherche open source tolérante aux fautes.
browserless|Navigateurs sans écran : captures, PDF, extraction.
scrapingbee|Extraction de données web avec proxys.
firecrawl|Transforme des sites en texte propre pour l'IA.
apify|Extracteurs et automatisations prêts à l'emploi.
serpapi|Résultats de moteurs de recherche en JSON.
exa|Recherche web conçue pour l'IA.
tavily|API de recherche pour agents IA.
turnstile|Contrôle anti-robots gratuit et privé pour formulaires.
hcaptcha|Contrôle anti-robots pour formulaires.
recaptcha|Le contrôle anti-robots de Google.
google-login|Votre propre client OAuth Google : le nom de votre application, sans page BitPull.
github-login|Votre propre application OAuth GitHub : le nom de votre application, sans page BitPull.
deepl|Traduction de haute qualité.
google-translate|Traduction dans plus de 100 langues.
exchangerate-api|Taux de change.
alpha-vantage|Cours des actions, devises et cryptomonnaies.
coingecko|Cours et données de marché des cryptomonnaies.
finnhub|Données et actualités boursières en temps réel.
newsapi|Titres d'actualité de nombreuses sources.
hunter|Trouvez et vérifiez des adresses e-mail.
zerobounce|Validation d'adresses e-mail.
lob|Envoyez lettres et cartes par la poste.
docusign|Signatures électroniques.
pdfmonkey|PDF à partir de modèles.
figma|Designs et cadres : mise en page, couleurs, polices et textes à copier.
zapier|Google Docs, Drive, Sheets et des milliers d'applications activées dans Zapier.
canva|Designs et kits de marque : couleurs, polices, textes.
context7|Documentation à jour de bibliothèques et frameworks.
deepwiki|Explications de dépôts GitHub publics.
cloudflare-docs|La documentation de Cloudflare (Workers, D1, R2…).
google-drive|Documents, feuilles, présentations et fichiers choisis, lus comme du texte.
astro-docs|La documentation d'Astro.
stripe+|Produits, prix et la documentation de Stripe.
supabase+|Les tables et le schéma de vos projets.
hubspot+|Contacts, entreprises et affaires.
notion+|Pages, bases et notes : briefs, textes, menus, tarifs.
airtable+|Bases et tables : produits, prix, listes à afficher.
asana+|Tâches, projets et leurs notes.
linear+|Tickets, projets et descriptions : quoi construire ensuite.
jira+|Tickets Jira et pages Confluence.
monday+|Tableaux, éléments et mises à jour.
sentry+|Les erreurs de vos applications et où elles se produisent.
github+|Dépôts, fichiers, tickets et pull requests.
vercel+|Projets, déploiements et leurs journaux.`,
  bn: `stripe|অনলাইন পেমেন্ট, সাবস্ক্রিপশন ও বিল।
paypal|PayPal, কার্ড ও পরে পরিশোধ দিয়ে চেকআউট।
paddle|সফটওয়্যার ও সাবস্ক্রিপশনের অফিসিয়াল বিক্রেতা।
lemonsqueezy|ডিজিটাল পণ্য ও সাবস্ক্রিপশন বিক্রি, ট্যাক্সসহ।
mollie|ইউরোপীয় পেমেন্ট: কার্ড, iDEAL, Bancontact, SEPA।
square|পেমেন্ট, দোকানের কাউন্টার ও অনলাইন চেকআউট।
adyen|বহু দেশে বড় প্রতিষ্ঠানের পেমেন্ট।
braintree|PayPal-এর কার্ড ও ওয়ালেট পেমেন্ট।
razorpay|ভারতে পেমেন্ট: UPI, কার্ড, নেটব্যাংকিং।
mercadopago|লাতিন আমেরিকায় পেমেন্ট।
gocardless|ডাইরেক্ট ডেবিট ও ব্যাংক পেমেন্ট।
coinbase-commerce|ক্রিপ্টোতে পেমেন্ট নিন।
satispay|ইতালি ও ইউরোপে মোবাইল পেমেন্ট।
klarna|এখন কিনুন, পরে দিন।
revolut-pay|Revolut Business-এর অনলাইন পেমেন্ট।
supabase|Postgres ডেটাবেস, লগইন ও ফাইল।
firebase|Google-এর Firestore, লগইন ও মেসেজিং।
neon|সার্ভার সামলানো ছাড়াই Postgres।
planetscale|সার্ভার সামলানো ছাড়াই MySQL ও Postgres।
turso|ব্যবহারকারীর কাছাকাছি SQLite ডেটাবেস (libSQL)।
upstash-redis|ক্যাশ, কাউন্টার ও সারির জন্য সার্ভারলেস Redis।
upstash-qstash|HTTP দিয়ে নির্ধারিত ও বিলম্বিত কাজ।
convex|ফাংশনসহ রিঅ্যাকটিভ ডেটাবেস।
appwrite|ওপেন সোর্স ব্যাকএন্ড: ডেটাবেস, লগইন, ফাইল।
hasura|আপনার ডেটাবেসে তাৎক্ষণিক GraphQL।
nhost|Postgres, GraphQL, লগইন ও ফাইল।
pocketbase|এক ফাইলে ওপেন সোর্স ব্যাকএন্ড।
aws-s3|AWS-এ ফাইল সংরক্ষণ।
backblaze-b2|কম খরচে ফাইল সংরক্ষণ।
clerk|লগইন ও ব্যবহারকারী ব্যবস্থাপনা।
auth0|ব্যবসায়িক অ্যাপের লগইন (Okta)।
openai|GPT মডেল, ছবি, কণ্ঠ ও এমবেডিং।
anthropic|Claude মডেল।
google-gemini|লেখা, ছবি ও ভিডিওর জন্য Gemini মডেল।
mistral|ইউরোপীয় ওপেন ও বাণিজ্যিক মডেল।
groq|খুব দ্রুত ওপেন মডেল।
together|ক্লাউডে ওপেন মডেল।
fireworks|দ্রুত উত্তরের ওপেন মডেল।
replicate|ছবি, ভিডিও ও অডিও মডেল চালান।
huggingface|হাজার হাজার ওপেন মডেল ব্যবহার।
cohere|খোঁজা, সাজানো ও চ্যাটের মডেল।
perplexity|ওয়েব খোঁজ ও উৎসসহ উত্তর।
deepseek|কম খরচে যুক্তি ও চ্যাটের মডেল।
xai|Grok মডেল।
openrouter|এক কী দিয়ে শত শত মডেল।
elevenlabs|স্বাভাবিক কণ্ঠ ও কথা।
stability|ছবি তৈরি ও সম্পাদনা।
deepgram|কথা থেকে লেখা ও ভয়েস এজেন্ট।
assemblyai|প্রতিলিপি ও অডিও বোঝা।
pinecone|AI খোঁজার ভেক্টর ডেটাবেস।
resend|আপনার নিজের ডোমেইন থেকে ইমেইল।
sendgrid|Twilio-র ইমেইল পাঠানো।
mailgun|ইমেইল পাঠানো ও গ্রহণ।
postmark|দ্রুত লেনদেন ইমেইল।
brevo|ইমেইল, SMS ও মার্কেটিং (আগে Sendinblue)।
mailersend|লেনদেন ইমেইল ও SMS।
loops|SaaS-এর ইমেইল: পণ্য ও মার্কেটিং।
amazon-ses|AWS-এ কম খরচে ইমেইল।
twilio|SMS, কল ও WhatsApp।
vonage|SMS, কল ও মেসেজিং API।
plivo|SMS ও কল।
telegram-bot|বট দিয়ে Telegram বার্তা পাঠান ও গ্রহণ করুন।
whatsapp-cloud|Meta-র WhatsApp Business বার্তা।
slack-webhook|Slack চ্যানেলে বার্তা পাঠান।
slack-bot|একটি Slack অ্যাপ যা লেখে ও উত্তর দেয়।
zoom|মিটিং তৈরি করে ও রেকর্ডিং পড়ে (আপনার Server-to-Server OAuth অ্যাপ দিয়ে)।
box|Box-এর ফাইল ও ফোল্ডার (আপনার অ্যাপের পরিচয় দিয়ে)।
discord-webhook|Discord চ্যানেলে বার্তা পাঠান।
discord-bot|স্ল্যাশ কমান্ডসহ Discord বট।
teams-webhook|Teams চ্যানেলে বার্তা পাঠান।
pusher|ব্রাউজারে তাৎক্ষণিক আপডেট।
ably|তাৎক্ষণিক বার্তা ও উপস্থিতি।
onesignal|পুশ বিজ্ঞপ্তি, ইমেইল ও SMS।
google-maps|মানচিত্র, স্থান, পথ ও স্থানাঙ্ক।
mapbox|নিজস্ব মানচিত্র, স্থানাঙ্ক ও দিকনির্দেশ।
here|মানচিত্র, পথ ও স্থানাঙ্ক।
tomtom|মানচিত্র, যানজট ও পথ।
opencage|সারা বিশ্বের স্থানাঙ্ক।
geoapify|OpenStreetMap-এ মানচিত্র, স্থান ও পথ।
locationiq|কম খরচে স্থানাঙ্ক ও মানচিত্র।
what3words|তিন শব্দের ঠিকানা।
radar|এলাকার সীমা, স্থানাঙ্ক ও ঠিকানার পরামর্শ।
openweather|এখনকার আবহাওয়া ও পূর্বাভাস।
weatherapi|আবহাওয়া, পূর্বাভাস ও জ্যোতির্বিদ্যা।
tomorrow-io|খুব স্থানীয় আবহাওয়ার তথ্য।
ipinfo|IP ঠিকানা থেকে দেশ ও শহর।
ipgeolocation|IP থেকে অবস্থান, সময় অঞ্চল ও মুদ্রা।
hubspot|CRM: যোগাযোগ, চুক্তি ও ফর্ম।
mailchimp|নিউজলেটার ও পাঠকগোষ্ঠী।
salesforce|সবচেয়ে বড় CRM।
pipedrive|বিক্রির ধাপের CRM।
zoho-crm|Zoho স্যুটের CRM।
activecampaign|স্বয়ংক্রিয় ইমেইল মার্কেটিং ও CRM।
klaviyo|অনলাইন দোকানের ইমেইল ও SMS।
kit|ক্রিয়েটরদের নিউজলেটার।
customer-io|ব্যবহারকারীর কাজ অনুযায়ী বার্তা।
intercom|গ্রাহক বার্তা ও সহায়তা।
zendesk|হেল্প ডেস্ক ও টিকিট।
freshdesk|হেল্প ডেস্ক ও টিকিট।
crisp|লাইভ চ্যাট ও যৌথ ইনবক্স।
attio|নমনীয় CRM।
close|বিক্রয় দলের CRM।
beehiiv|নিউজলেটার প্ল্যাটফর্ম।
shopify|অনলাইন দোকান: পণ্য, কার্ট ও অর্ডার।
woocommerce|WordPress দোকান।
bigcommerce|অনলাইন দোকানের প্ল্যাটফর্ম।
gumroad|সহজে ডিজিটাল পণ্য বিক্রি।
ecwid|যেকোনো সাইটে যোগ করার দোকান।
printful|চাহিদামতো ছাপা ও ড্রপশিপিং।
printify|চাহিদামতো ছাপা।
shippo|শিপিং লেবেল ও খরচ।
easypost|বহু কুরিয়ারে শিপিং।
sendcloud|ইউরোপীয় দোকানের শিপিং।
snipcart|যেকোনো সাইটে যোগ করার কার্ট।
etsy|আপনার Etsy দোকানের পণ্য।
medusa|ওপেন সোর্স কমার্স ব্যাকএন্ড।
swell|নির্দিষ্ট চেহারা ছাড়া কমার্স।
notion|আপনার অ্যাপের বিষয়বস্তু হিসেবে পেজ ও ডেটাবেস।
airtable|আপনার তথ্যের টেবিল ও ডেটাবেস।
google-sheets|স্প্রেডশিট পড়ুন ও লিখুন।
google-calendar|ক্যালেন্ডারের ইভেন্ট পড়ুন ও যোগ করুন।
calendly|বুকিং লিংক ও নির্ধারিত ইভেন্ট।
cal-com|ওপেন সোর্স সময়সূচি।
trello|বোর্ড, তালিকা ও কার্ড।
asana|কাজ ও প্রজেক্ট।
linear|পণ্য দলের ইস্যু।
jira|Atlassian-এর ইস্যু ও প্রজেক্ট।
clickup|কাজ, নথি ও লক্ষ্য।
monday|কাজের বোর্ড।
todoist|করণীয় তালিকা।
typeform|ফর্ম ও জরিপ।
tally|বিনামূল্যের ফর্ম।
zapier-webhook|আপনার অ্যাপ থেকে Zap চালু করুন।
make-webhook|আপনার অ্যাপ থেকে Make সিনারিও চালু করুন।
n8n-webhook|আপনার অ্যাপ থেকে n8n ওয়ার্কফ্লো চালু করুন।
x|X-এ পোস্ট পড়ুন ও প্রকাশ করুন।
meta-graph|Facebook পেজ: পোস্ট ও বার্তা।
instagram|আপনার পোস্ট দেখান এবং ছবি ও ভিডিও প্রকাশ করুন।
linkedin|LinkedIn-এ পোস্ট শেয়ার করুন।
youtube|ভিডিও, চ্যানেল ও প্লেলিস্ট।
tiktok|TikTok ভিডিও বসান ও প্রকাশ করুন।
pinterest|পিন ও বোর্ড।
reddit|Reddit-এর পোস্ট ও মন্তব্য।
bluesky|Bluesky-তে পোস্ট করুন।
mastodon|Mastodon সার্ভারে পোস্ট করুন।
twitch|লাইভ, চ্যানেল ও ক্লিপ।
spotify|গানের তালিকা, প্লেলিস্ট ও প্লেয়ার।
cloudinary|ছবি ও ভিডিও আপলোড, আকার বদল ও বিতরণ।
imagekit|ছবির CDN ও রূপান্তর।
uploadcare|ফাইল আপলোড ও ছবির CDN।
mux|ভিডিও হোস্টিং ও স্ট্রিমিং।
vimeo|ভিডিও হোস্টিং ও প্লেয়ার।
unsplash|বিনামূল্যে উচ্চ মানের ছবি।
pexels|বিনামূল্যে ছবি ও ভিডিও।
giphy|GIF ও স্টিকার।
cloudflare-stream|ভিডিও আপলোড, এনকোডিং ও চালানো।
cloudflare-images|ছবি সংরক্ষণ ও আকার বদল।
bunny|CDN, সংরক্ষণ ও ভিডিও।
tmdb|সিনেমা ও টিভি শোর তথ্য।
google-analytics|ভিজিট ও ইভেন্ট (GA4)।
plausible|গোপনীয়তাবান্ধব ওয়েব পরিসংখ্যান।
posthog|পণ্য বিশ্লেষণ, ফিচার ফ্ল্যাগ ও রিপ্লে।
mixpanel|পণ্য বিশ্লেষণ।
amplitude|পণ্য বিশ্লেষণ।
segment|ইভেন্ট সংগ্রহ করে অন্য টুলে পাঠায়।
sentry|ত্রুটি নজরদারি।
better-stack|লগ ও সাইট চালু থাকার নজরদারি।
umami|সহজ, ব্যক্তিগত পরিসংখ্যান।
fathom|গোপনীয়তা-প্রথম পরিসংখ্যান।
github|রিপোজিটরি, ইস্যু ও রিলিজ।
gitlab|রিপোজিটরি, ইস্যু ও পাইপলাইন।
vercel|Vercel-এ ডিপ্লয় ও প্রজেক্ট।
netlify|Netlify-এ সাইট ও বিল্ড।
cloudflare-api|আপনার নিজের Cloudflare অ্যাকাউন্ট: DNS, Workers AI ও আরও কিছু।
algolia|আপনার বিষয়বস্তুতে দ্রুত খোঁজ।
meilisearch|ওপেন সোর্স সার্চ ইঞ্জিন।
typesense|বানান ভুল মেনে নেওয়া ওপেন সোর্স খোঁজ।
browserless|পর্দাহীন ব্রাউজার: স্ক্রিনশট, PDF, তথ্য সংগ্রহ।
scrapingbee|প্রক্সি দিয়ে ওয়েব তথ্য সংগ্রহ।
firecrawl|ওয়েবসাইটকে AI-এর জন্য পরিষ্কার লেখায় বদলায়।
apify|তৈরি স্ক্র্যাপার ও অটোমেশন।
serpapi|সার্চ ইঞ্জিনের ফল JSON-এ।
exa|AI-এর জন্য তৈরি ওয়েব খোঁজ।
tavily|AI এজেন্টের সার্চ API।
turnstile|ফর্মের জন্য বিনামূল্যে, ব্যক্তিগত বট যাচাই।
hcaptcha|ফর্মের জন্য বট যাচাই।
recaptcha|Google-এর বট যাচাই।
google-login|আপনার নিজের Google OAuth ক্লায়েন্ট: আপনার অ্যাপের নাম, BitPull পেজ ছাড়া।
github-login|আপনার নিজের GitHub OAuth অ্যাপ: আপনার অ্যাপের নাম, BitPull পেজ ছাড়া।
deepl|উচ্চ মানের অনুবাদ।
google-translate|১০০-র বেশি ভাষায় অনুবাদ।
exchangerate-api|মুদ্রার বিনিময় হার।
alpha-vantage|শেয়ার, বৈদেশিক মুদ্রা ও ক্রিপ্টোর দাম।
coingecko|ক্রিপ্টোর দাম ও বাজারের তথ্য।
finnhub|শেয়ারবাজারের তাৎক্ষণিক তথ্য ও খবর।
newsapi|বহু উৎসের শিরোনাম।
hunter|ইমেইল ঠিকানা খুঁজুন ও যাচাই করুন।
zerobounce|ইমেইল ঠিকানা যাচাই।
lob|ডাকে চিঠি ও পোস্টকার্ড পাঠান।
docusign|ইলেকট্রনিক স্বাক্ষর।
pdfmonkey|টেমপ্লেট থেকে PDF।
figma|ডিজাইন ও ফ্রেম: কপি করার লেআউট, রং, ফন্ট ও লেখা।
zapier|Google Docs, Drive, Sheets ও Zapier-এ আপনার চালু করা হাজারো অ্যাপ।
canva|ডিজাইন ও ব্র্যান্ড কিট: রং, ফন্ট, লেখা।
context7|লাইব্রেরি ও ফ্রেমওয়ার্কের হালনাগাদ নথি।
deepwiki|উন্মুক্ত GitHub রিপোজিটরির ব্যাখ্যা।
cloudflare-docs|Cloudflare-এর নথি (Workers, D1, R2…)।
google-drive|আপনার বাছাই করা নথি, শিট, স্লাইড ও ফাইল, লেখা হিসেবে পড়া।
astro-docs|Astro-র নথি।
stripe+|পণ্য, দাম ও Stripe-এর নথি।
supabase+|আপনার প্রজেক্টের টেবিল ও কাঠামো।
hubspot+|যোগাযোগ, প্রতিষ্ঠান ও চুক্তি।
notion+|পেজ, ডেটাবেস ও নোট: বিবরণ, লেখা, মেনু, মূল্যতালিকা।
airtable+|বেস ও টেবিল: দেখানোর পণ্য, দাম, তালিকা।
asana+|কাজ, প্রজেক্ট ও তাদের নোট।
linear+|ইস্যু, প্রজেক্ট ও বিবরণ: এরপর কী বানাতে হবে।
jira+|Jira ইস্যু ও Confluence পেজ।
monday+|বোর্ড, আইটেম ও আপডেট।
sentry+|আপনার অ্যাপের ত্রুটি ও কোথায় ঘটে।
github+|রিপোজিটরি, ফাইল, ইস্যু ও পুল রিকোয়েস্ট।
vercel+|প্রজেক্ট, ডিপ্লয় ও তাদের লগ।`,
  pt: `stripe|Pagamentos online, assinaturas e faturas.
paypal|Pagamento com PayPal, cartões e Pague depois.
paddle|Vendedor oficial para software e assinaturas.
lemonsqueezy|Venda produtos digitais e assinaturas, com impostos resolvidos.
mollie|Pagamentos europeus: cartões, iDEAL, Bancontact, SEPA.
square|Pagamentos, caixa na loja e online.
adyen|Pagamentos para grandes empresas em muitos países.
braintree|Pagamentos com cartão e carteira do PayPal.
razorpay|Pagamentos na Índia: UPI, cartões, banco online.
mercadopago|Pagamentos na América Latina.
gocardless|Débito direto e pagamentos bancários.
coinbase-commerce|Aceite pagamentos em criptomoedas.
satispay|Pagamentos pelo celular na Itália e na Europa.
klarna|Compre agora, pague depois.
revolut-pay|Pagamentos online do Revolut Business.
supabase|Banco de dados Postgres, login e arquivos.
firebase|Firestore, login e mensagens do Google.
neon|Postgres sem servidor para cuidar.
planetscale|MySQL e Postgres sem servidor para cuidar.
turso|Bancos SQLite perto do usuário (libSQL).
upstash-redis|Redis sem servidor para cache, contadores e filas.
upstash-qstash|Tarefas agendadas e adiadas por HTTP.
convex|Banco de dados reativo com funções.
appwrite|Backend de código aberto: dados, login, arquivos.
hasura|GraphQL imediato nos seus bancos de dados.
nhost|Postgres, GraphQL, login e arquivos.
pocketbase|Backend de código aberto em um só arquivo.
aws-s3|Armazenamento de arquivos na AWS.
backblaze-b2|Armazenamento de arquivos barato.
clerk|Login e gestão de usuários.
auth0|Login para apps de empresas (Okta).
openai|Modelos GPT, imagens, voz e embeddings.
anthropic|Modelos Claude.
google-gemini|Modelos Gemini para texto, imagens e vídeo.
mistral|Modelos europeus abertos e comerciais.
groq|Modelos abertos muito rápidos.
together|Modelos abertos na nuvem.
fireworks|Modelos abertos com respostas rápidas.
replicate|Modelos de imagem, vídeo e áudio.
huggingface|Milhares de modelos abertos para usar.
cohere|Modelos para busca, reordenação e chat.
perplexity|Respostas com busca na web e fontes.
deepseek|Modelos baratos de raciocínio e chat.
xai|Modelos Grok.
openrouter|Centenas de modelos com uma só chave.
elevenlabs|Vozes naturais e fala.
stability|Criação e edição de imagens.
deepgram|Voz para texto e agentes de voz.
assemblyai|Transcrição e compreensão de áudio.
pinecone|Banco vetorial para busca com IA.
resend|E-mail do seu próprio domínio.
sendgrid|Envio de e-mail, da Twilio.
mailgun|Envio e recebimento de e-mail.
postmark|E-mail transacional rápido.
brevo|E-mail, SMS e marketing (antigo Sendinblue).
mailersend|E-mail transacional e SMS.
loops|E-mail para SaaS: produto e marketing.
amazon-ses|E-mail barato na AWS.
twilio|SMS, voz e WhatsApp.
vonage|APIs de SMS, voz e mensagens.
plivo|SMS e voz.
telegram-bot|Envie e receba mensagens do Telegram com um bot.
whatsapp-cloud|Mensagens do WhatsApp Business, da Meta.
slack-webhook|Publique mensagens em um canal do Slack.
slack-bot|Um app do Slack que publica e responde.
zoom|Cria reuniões e lê gravações (com seu app Server-to-Server OAuth).
box|Arquivos e pastas no Box (com seu app e as credenciais dele).
discord-webhook|Publique mensagens em um canal do Discord.
discord-bot|Um bot do Discord com comandos de barra.
teams-webhook|Publique mensagens em um canal do Teams.
pusher|Atualizações em tempo real no navegador.
ably|Mensagens e presença em tempo real.
onesignal|Notificações push, e-mail e SMS.
google-maps|Mapas, lugares, rotas e coordenadas.
mapbox|Mapas sob medida, coordenadas e direções.
here|Mapas, rotas e coordenadas.
tomtom|Mapas, trânsito e rotas.
opencage|Coordenadas no mundo todo.
geoapify|Mapas, lugares e rotas no OpenStreetMap.
locationiq|Coordenadas e mapas a baixo custo.
what3words|Endereços de três palavras.
radar|Áreas geográficas, coordenadas e endereços sugeridos.
openweather|Tempo agora e previsões.
weatherapi|Tempo, previsões e astronomia.
tomorrow-io|Dados do tempo muito locais.
ipinfo|País e cidade a partir de um IP.
ipgeolocation|Localização, fuso horário e moeda por IP.
hubspot|CRM: contatos, negócios e formulários.
mailchimp|Newsletters e públicos.
salesforce|O maior CRM.
pipedrive|CRM para acompanhar vendas.
zoho-crm|O CRM do pacote Zoho.
activecampaign|E-mail marketing automático e CRM.
klaviyo|E-mail e SMS para lojas online.
kit|Newsletters para criadores.
customer-io|Mensagens conforme o que os usuários fazem.
intercom|Mensagens e atendimento ao cliente.
zendesk|Suporte e chamados.
freshdesk|Suporte e chamados.
crisp|Chat ao vivo e caixa compartilhada.
attio|CRM flexível.
close|CRM para equipes de vendas.
beehiiv|Plataforma de newsletters.
shopify|Loja online: produtos, carrinho e pedidos.
woocommerce|Lojas WordPress.
bigcommerce|Plataforma de loja online.
gumroad|Venda produtos digitais com facilidade.
ecwid|Loja para adicionar a qualquer site.
printful|Impressão sob demanda e dropshipping.
printify|Impressão sob demanda.
shippo|Etiquetas e preços de envio.
easypost|Envios com muitas transportadoras.
sendcloud|Envios para lojas europeias.
snipcart|Carrinho para adicionar a qualquer site.
etsy|Os anúncios da sua loja na Etsy.
medusa|Backend de comércio de código aberto.
swell|Comércio sem interface fixa.
notion|Páginas e bancos de dados como conteúdo do seu app.
airtable|Tabelas e banco de dados para seus dados.
google-sheets|Leia e escreva em uma planilha.
google-calendar|Leia e adicione eventos da agenda.
calendly|Links de agendamento e compromissos.
cal-com|Agendamento de código aberto.
trello|Quadros, listas e cartões.
asana|Tarefas e projetos.
linear|Tarefas para equipes de produto.
jira|Tarefas e projetos da Atlassian.
clickup|Tarefas, documentos e metas.
monday|Quadros de trabalho.
todoist|Listas de tarefas.
typeform|Formulários e pesquisas.
tally|Formulários grátis.
zapier-webhook|Inicie um Zap pelo seu app.
make-webhook|Inicie um cenário do Make pelo seu app.
n8n-webhook|Inicie um fluxo do n8n pelo seu app.
x|Leia e publique no X.
meta-graph|Páginas do Facebook: posts e mensagens.
instagram|Mostre seus posts e publique fotos e vídeos.
linkedin|Compartilhe posts no LinkedIn.
youtube|Vídeos, canais e playlists.
tiktok|Incorpore e publique vídeos do TikTok.
pinterest|Pins e pastas.
reddit|Posts e comentários do Reddit.
bluesky|Publique no Bluesky.
mastodon|Publique em um servidor Mastodon.
twitch|Transmissões, canais e clipes.
spotify|Catálogo de músicas, playlists e players.
cloudinary|Envio, redimensionamento e entrega de imagens e vídeos.
imagekit|CDN e transformações de imagens.
uploadcare|Envio de arquivos e CDN de imagens.
mux|Hospedagem e streaming de vídeo.
vimeo|Hospedagem e players de vídeo.
unsplash|Fotos grátis de alta qualidade.
pexels|Fotos e vídeos grátis.
giphy|GIFs e figurinhas.
cloudflare-stream|Envio, codificação e reprodução de vídeo.
cloudflare-images|Armazenamento e redimensionamento de imagens.
bunny|CDN, armazenamento e vídeo.
tmdb|Dados de filmes e séries.
google-analytics|Visitas e eventos (GA4).
plausible|Estatísticas web que respeitam a privacidade.
posthog|Análise de produto, liberação gradual e gravações.
mixpanel|Análise de produto.
amplitude|Análise de produto.
segment|Coleta eventos e os envia a outras ferramentas.
sentry|Acompanhamento de erros.
better-stack|Logs e monitoramento de disponibilidade.
umami|Estatísticas simples e privadas.
fathom|Estatísticas com a privacidade em primeiro lugar.
github|Repositórios, issues e versões.
gitlab|Repositórios, issues e pipelines.
vercel|Publicações e projetos na Vercel.
netlify|Sites e builds na Netlify.
cloudflare-api|Sua própria conta Cloudflare: DNS, Workers AI e mais.
algolia|Busca rápida no seu conteúdo.
meilisearch|Mecanismo de busca de código aberto.
typesense|Busca de código aberto que tolera erros de digitação.
browserless|Navegadores sem tela: capturas, PDFs, extração.
scrapingbee|Extração de dados da web com proxies.
firecrawl|Transforma sites em texto limpo para a IA.
apify|Extratores e automações prontos.
serpapi|Resultados de buscadores em JSON.
exa|Busca na web feita para IA.
tavily|API de busca para agentes de IA.
turnstile|Verificação antirrobô grátis e privada para formulários.
hcaptcha|Verificação antirrobô para formulários.
recaptcha|A verificação antirrobô do Google.
google-login|Seu próprio cliente OAuth do Google: o nome do seu app, sem página da BitPull.
github-login|Seu próprio app OAuth do GitHub: o nome do seu app, sem página da BitPull.
deepl|Tradução de alta qualidade.
google-translate|Tradução em mais de 100 idiomas.
exchangerate-api|Taxas de câmbio.
alpha-vantage|Preços de ações, câmbio e criptomoedas.
coingecko|Preços e dados de mercado de criptomoedas.
finnhub|Dados e notícias da bolsa em tempo real.
newsapi|Manchetes de muitas fontes.
hunter|Encontre e verifique endereços de e-mail.
zerobounce|Validação de endereços de e-mail.
lob|Envie cartas e cartões pelo correio.
docusign|Assinaturas eletrônicas.
pdfmonkey|PDFs a partir de modelos.
figma|Designs e frames: layout, cores, fontes e textos para copiar.
zapier|Google Docs, Drive, Sheets e milhares de apps que você ativa no Zapier.
canva|Designs e kits de marca: cores, fontes, textos.
context7|Documentação atualizada de bibliotecas e frameworks.
deepwiki|Explicações de repositórios públicos do GitHub.
cloudflare-docs|A documentação da Cloudflare (Workers, D1, R2…).
google-drive|Documentos, planilhas, apresentações e arquivos escolhidos, lidos como texto.
astro-docs|A documentação do Astro.
stripe+|Produtos, preços e a documentação do Stripe.
supabase+|As tabelas e o esquema dos seus projetos.
hubspot+|Contatos, empresas e negócios.
notion+|Páginas, bancos de dados e notas: briefings, textos, menus, preços.
airtable+|Bases e tabelas: produtos, preços, listas para mostrar.
asana+|Tarefas, projetos e suas notas.
linear+|Issues, projetos e descrições: o que criar depois.
jira+|Tarefas do Jira e páginas do Confluence.
monday+|Quadros, itens e novidades.
sentry+|Os erros dos seus apps e onde acontecem.
github+|Repositórios, arquivos, issues e pull requests.
vercel+|Projetos, publicações e seus logs.`,
  ru: `stripe|Онлайн-платежи, подписки и счета.
paypal|Оплата через PayPal, картой и с отсрочкой.
paddle|Официальный продавец программ и подписок.
lemonsqueezy|Продажа цифровых товаров и подписок, налоги учтены.
mollie|Европейские платежи: карты, iDEAL, Bancontact, SEPA.
square|Платежи, касса в магазине и онлайн.
adyen|Платежи для крупных компаний во многих странах.
braintree|Оплата картами и кошельками от PayPal.
razorpay|Платежи в Индии: UPI, карты, интернет-банк.
mercadopago|Платежи в Латинской Америке.
gocardless|Прямое списание и банковские платежи.
coinbase-commerce|Приём платежей в криптовалюте.
satispay|Мобильные платежи в Италии и Европе.
klarna|Купи сейчас, заплати потом.
revolut-pay|Онлайн-платежи Revolut Business.
supabase|База Postgres, вход и файлы.
firebase|Firestore, вход и сообщения от Google.
neon|Postgres без своего сервера.
planetscale|MySQL и Postgres без своего сервера.
turso|Базы SQLite рядом с пользователем (libSQL).
upstash-redis|Redis без своего сервера: кэш, счётчики, очереди.
upstash-qstash|Задачи по расписанию и с задержкой через HTTP.
convex|Реактивная база данных с функциями.
appwrite|Открытый бэкенд: база, вход, файлы.
hasura|Мгновенный GraphQL поверх ваших баз.
nhost|Postgres, GraphQL, вход и файлы.
pocketbase|Открытый бэкенд в одном файле.
aws-s3|Хранение файлов на AWS.
backblaze-b2|Недорогое хранение файлов.
clerk|Вход и управление пользователями.
auth0|Вход для бизнес-приложений (Okta).
openai|Модели GPT, изображения, речь и эмбеддинги.
anthropic|Модели Claude.
google-gemini|Модели Gemini для текста, изображений и видео.
mistral|Европейские открытые и коммерческие модели.
groq|Очень быстрые открытые модели.
together|Открытые модели в облаке.
fireworks|Открытые модели с быстрыми ответами.
replicate|Модели для изображений, видео и звука.
huggingface|Тысячи открытых моделей для работы.
cohere|Модели для поиска, ранжирования и чата.
perplexity|Ответы с поиском в интернете и источниками.
deepseek|Недорогие модели для рассуждений и чата.
xai|Модели Grok.
openrouter|Сотни моделей по одному ключу.
elevenlabs|Естественные голоса и речь.
stability|Создание и правка изображений.
deepgram|Речь в текст и голосовые агенты.
assemblyai|Расшифровка и понимание звука.
pinecone|Векторная база для поиска с ИИ.
resend|Письма с вашего домена.
sendgrid|Отправка писем от Twilio.
mailgun|Отправка и приём писем.
postmark|Быстрые служебные письма.
brevo|Письма, SMS и маркетинг (бывший Sendinblue).
mailersend|Служебные письма и SMS.
loops|Письма для SaaS: продукт и маркетинг.
amazon-ses|Недорогие письма на AWS.
twilio|SMS, звонки и WhatsApp.
vonage|API для SMS, звонков и сообщений.
plivo|SMS и звонки.
telegram-bot|Отправка и приём сообщений Telegram через бота.
whatsapp-cloud|Сообщения WhatsApp Business от Meta.
slack-webhook|Сообщения в канал Slack.
slack-bot|Приложение Slack, которое пишет и отвечает.
zoom|Создаёт встречи и читает записи (с вашим приложением Server-to-Server OAuth).
box|Файлы и папки в Box (с вашим приложением и его данными).
discord-webhook|Сообщения в канал Discord.
discord-bot|Бот Discord со слеш-командами.
teams-webhook|Сообщения в канал Teams.
pusher|Обновления в браузере в реальном времени.
ably|Сообщения и присутствие в реальном времени.
onesignal|Push-уведомления, письма и SMS.
google-maps|Карты, места, маршруты и координаты.
mapbox|Свои карты, координаты и маршруты.
here|Карты, маршруты и координаты.
tomtom|Карты, пробки и маршруты.
opencage|Координаты по всему миру.
geoapify|Карты, места и маршруты на OpenStreetMap.
locationiq|Недорогие координаты и карты.
what3words|Адреса из трёх слов.
radar|Геозоны, координаты и подсказки адресов.
openweather|Погода сейчас и прогнозы.
weatherapi|Погода, прогнозы и астрономия.
tomorrow-io|Очень точная местная погода.
ipinfo|Страна и город по IP-адресу.
ipgeolocation|Место, часовой пояс и валюта по IP.
hubspot|CRM: контакты, сделки и формы.
mailchimp|Рассылки и аудитории.
salesforce|Самая большая CRM.
pipedrive|CRM для ведения продаж.
zoho-crm|CRM из пакета Zoho.
activecampaign|Автоматические рассылки и CRM.
klaviyo|Письма и SMS для интернет-магазинов.
kit|Рассылки для авторов.
customer-io|Сообщения в ответ на действия пользователей.
intercom|Общение с клиентами и поддержка.
zendesk|Поддержка и заявки.
freshdesk|Поддержка и заявки.
crisp|Живой чат и общий ящик.
attio|Гибкая CRM.
close|CRM для отделов продаж.
beehiiv|Платформа для рассылок.
shopify|Интернет-магазин: товары, корзина и заказы.
woocommerce|Магазины на WordPress.
bigcommerce|Платформа для интернет-магазинов.
gumroad|Простая продажа цифровых товаров.
ecwid|Магазин для любого сайта.
printful|Печать по требованию и дропшиппинг.
printify|Печать по требованию.
shippo|Этикетки и тарифы доставки.
easypost|Доставка многими перевозчиками.
sendcloud|Доставка для европейских магазинов.
snipcart|Корзина для любого сайта.
etsy|Товары вашего магазина Etsy.
medusa|Открытый бэкенд для магазинов.
swell|Коммерция без готового интерфейса.
notion|Страницы и базы как содержимое вашего приложения.
airtable|Таблица-база для ваших данных.
google-sheets|Чтение и запись таблицы.
google-calendar|Чтение и добавление событий календаря.
calendly|Ссылки для записи и встречи.
cal-com|Запись на встречи, открытый код.
trello|Доски, списки и карточки.
asana|Задачи и проекты.
linear|Задачи для продуктовых команд.
jira|Задачи и проекты от Atlassian.
clickup|Задачи, документы и цели.
monday|Рабочие доски.
todoist|Списки дел.
typeform|Формы и опросы.
tally|Бесплатные формы.
zapier-webhook|Запуск Zap из вашего приложения.
make-webhook|Запуск сценария Make из вашего приложения.
n8n-webhook|Запуск процесса n8n из вашего приложения.
x|Чтение и публикация постов в X.
meta-graph|Страницы Facebook: посты и сообщения.
instagram|Показ ваших постов и публикация фото и видео.
linkedin|Публикации в LinkedIn.
youtube|Видео, каналы и плейлисты.
tiktok|Вставка и публикация видео TikTok.
pinterest|Пины и доски.
reddit|Посты и комментарии Reddit.
bluesky|Публикации в Bluesky.
mastodon|Публикации на сервере Mastodon.
twitch|Трансляции, каналы и клипы.
spotify|Каталог музыки, плейлисты и плееры.
cloudinary|Загрузка, размер и доставка изображений и видео.
imagekit|CDN и обработка изображений.
uploadcare|Загрузка файлов и CDN изображений.
mux|Хостинг и трансляция видео.
vimeo|Хостинг и плееры видео.
unsplash|Бесплатные фото высокого качества.
pexels|Бесплатные фото и видео.
giphy|GIF и стикеры.
cloudflare-stream|Загрузка, кодирование и показ видео.
cloudflare-images|Хранение и изменение размера изображений.
bunny|CDN, хранение и видео.
tmdb|Данные о фильмах и сериалах.
google-analytics|Посещения и события (GA4).
plausible|Веб-статистика с уважением к приватности.
posthog|Аналитика продукта, поэтапное включение и записи.
mixpanel|Аналитика продукта.
amplitude|Аналитика продукта.
segment|Собирает события и отправляет их в другие сервисы.
sentry|Отслеживание ошибок.
better-stack|Журналы и контроль доступности.
umami|Простая приватная статистика.
fathom|Статистика, где приватность на первом месте.
github|Репозитории, задачи и релизы.
gitlab|Репозитории, задачи и пайплайны.
vercel|Публикации и проекты на Vercel.
netlify|Сайты и сборки на Netlify.
cloudflare-api|Ваш аккаунт Cloudflare: DNS, Workers AI и другое.
algolia|Быстрый поиск по вашему содержимому.
meilisearch|Открытый поисковый движок.
typesense|Открытый поиск, прощающий опечатки.
browserless|Браузеры без экрана: снимки, PDF, сбор данных.
scrapingbee|Сбор данных с сайтов через прокси.
firecrawl|Превращает сайты в чистый текст для ИИ.
apify|Готовые сборщики данных и автоматизации.
serpapi|Результаты поисковиков в JSON.
exa|Веб-поиск, созданный для ИИ.
tavily|API поиска для ИИ-агентов.
turnstile|Бесплатная приватная защита форм от ботов.
hcaptcha|Защита форм от ботов.
recaptcha|Защита от ботов от Google.
google-login|Ваш клиент Google OAuth: имя вашего приложения, без страницы BitPull.
github-login|Ваше приложение GitHub OAuth: имя вашего приложения, без страницы BitPull.
deepl|Качественный перевод.
google-translate|Перевод более чем на 100 языков.
exchangerate-api|Курсы валют.
alpha-vantage|Цены акций, валют и криптовалют.
coingecko|Цены и рынок криптовалют.
finnhub|Биржевые данные и новости в реальном времени.
newsapi|Заголовки из многих источников.
hunter|Поиск и проверка адресов почты.
zerobounce|Проверка адресов почты.
lob|Отправка писем и открыток обычной почтой.
docusign|Электронные подписи.
pdfmonkey|PDF по шаблонам.
figma|Макеты и фреймы: расположение, цвета, шрифты и тексты.
zapier|Google Docs, Drive, Sheets и тысячи приложений, включённых в Zapier.
canva|Макеты и наборы бренда: цвета, шрифты, тексты.
context7|Свежая документация библиотек и фреймворков.
deepwiki|Объяснения публичных репозиториев GitHub.
cloudflare-docs|Документация Cloudflare (Workers, D1, R2…).
google-drive|Выбранные документы, таблицы, презентации и файлы в виде текста.
astro-docs|Документация Astro.
stripe+|Товары, цены и документация Stripe.
supabase+|Таблицы и схема ваших проектов.
hubspot+|Контакты, компании и сделки.
notion+|Страницы, базы и заметки: задания, тексты, меню, цены.
airtable+|Базы и таблицы: товары, цены, списки для показа.
asana+|Задачи, проекты и заметки к ним.
linear+|Задачи, проекты и описания: что делать дальше.
jira+|Задачи Jira и страницы Confluence.
monday+|Доски, элементы и обновления.
sentry+|Ошибки ваших приложений и где они возникают.
github+|Репозитории, файлы, задачи и pull request.
vercel+|Проекты, публикации и их журналы.`,
  id: `stripe|Pembayaran online, langganan, dan tagihan.
paypal|Pembayaran dengan PayPal, kartu, dan Bayar Nanti.
paddle|Penjual resmi untuk perangkat lunak dan langganan.
lemonsqueezy|Jual produk digital dan langganan, pajak sudah diurus.
mollie|Pembayaran Eropa: kartu, iDEAL, Bancontact, SEPA.
square|Pembayaran, kasir toko, dan checkout online.
adyen|Pembayaran perusahaan besar di banyak negara.
braintree|Pembayaran kartu dan dompet dari PayPal.
razorpay|Pembayaran di India: UPI, kartu, perbankan online.
mercadopago|Pembayaran di Amerika Latin.
gocardless|Debit langsung dan pembayaran bank.
coinbase-commerce|Terima pembayaran kripto.
satispay|Pembayaran lewat ponsel di Italia dan Eropa.
klarna|Beli sekarang, bayar nanti.
revolut-pay|Pembayaran online Revolut Business.
supabase|Basis data Postgres, login, dan file.
firebase|Firestore, login, dan pesan dari Google.
neon|Postgres tanpa mengurus server.
planetscale|MySQL dan Postgres tanpa mengurus server.
turso|Basis data SQLite dekat pengguna (libSQL).
upstash-redis|Redis tanpa server untuk cache, penghitung, dan antrean.
upstash-qstash|Tugas terjadwal dan tertunda lewat HTTP.
convex|Basis data reaktif dengan fungsi.
appwrite|Backend sumber terbuka: data, login, file.
hasura|GraphQL instan di atas basis data Anda.
nhost|Postgres, GraphQL, login, dan file.
pocketbase|Backend sumber terbuka dalam satu file.
aws-s3|Penyimpanan file di AWS.
backblaze-b2|Penyimpanan file murah.
clerk|Login dan pengelolaan pengguna.
auth0|Login untuk aplikasi bisnis (Okta).
openai|Model GPT, gambar, suara, dan embedding.
anthropic|Model Claude.
google-gemini|Model Gemini untuk teks, gambar, dan video.
mistral|Model Eropa terbuka dan komersial.
groq|Model terbuka yang sangat cepat.
together|Model terbuka di cloud.
fireworks|Model terbuka dengan jawaban cepat.
replicate|Model gambar, video, dan audio.
huggingface|Ribuan model terbuka siap pakai.
cohere|Model untuk pencarian, pengurutan, dan chat.
perplexity|Jawaban dengan pencarian web dan sumbernya.
deepseek|Model murah untuk penalaran dan chat.
xai|Model Grok.
openrouter|Ratusan model dengan satu kunci.
elevenlabs|Suara dan ucapan alami.
stability|Membuat dan menyunting gambar.
deepgram|Suara ke teks dan agen suara.
assemblyai|Transkripsi dan pemahaman audio.
pinecone|Basis data vektor untuk pencarian AI.
resend|Email dari domain Anda sendiri.
sendgrid|Pengiriman email oleh Twilio.
mailgun|Kirim dan terima email.
postmark|Email transaksi yang cepat.
brevo|Email, SMS, dan pemasaran (dulu Sendinblue).
mailersend|Email transaksi dan SMS.
loops|Email untuk SaaS: produk dan pemasaran.
amazon-ses|Email murah di AWS.
twilio|SMS, telepon, dan WhatsApp.
vonage|API SMS, telepon, dan pesan.
plivo|SMS dan telepon.
telegram-bot|Kirim dan terima pesan Telegram dengan bot.
whatsapp-cloud|Pesan WhatsApp Business dari Meta.
slack-webhook|Kirim pesan ke kanal Slack.
slack-bot|Aplikasi Slack yang menulis dan menjawab.
zoom|Membuat rapat dan membaca rekaman (dengan aplikasi Server-to-Server OAuth Anda).
box|File dan folder di Box (dengan aplikasi Anda dan kredensialnya).
discord-webhook|Kirim pesan ke kanal Discord.
discord-bot|Bot Discord dengan perintah garis miring.
teams-webhook|Kirim pesan ke kanal Teams.
pusher|Pembaruan langsung di browser.
ably|Pesan dan kehadiran secara langsung.
onesignal|Notifikasi push, email, dan SMS.
google-maps|Peta, tempat, rute, dan koordinat.
mapbox|Peta khusus, koordinat, dan petunjuk arah.
here|Peta, rute, dan koordinat.
tomtom|Peta, lalu lintas, dan rute.
opencage|Koordinat di seluruh dunia.
geoapify|Peta, tempat, dan rute di OpenStreetMap.
locationiq|Koordinat dan peta murah.
what3words|Alamat tiga kata.
radar|Zona geografis, koordinat, dan saran alamat.
openweather|Cuaca saat ini dan prakiraan.
weatherapi|Cuaca, prakiraan, dan astronomi.
tomorrow-io|Data cuaca yang sangat lokal.
ipinfo|Negara dan kota dari alamat IP.
ipgeolocation|Lokasi, zona waktu, dan mata uang dari IP.
hubspot|CRM: kontak, transaksi, dan formulir.
mailchimp|Buletin dan audiens.
salesforce|CRM terbesar.
pipedrive|CRM untuk alur penjualan.
zoho-crm|CRM dari rangkaian Zoho.
activecampaign|Pemasaran email otomatis dan CRM.
klaviyo|Email dan SMS untuk toko online.
kit|Buletin untuk kreator.
customer-io|Pesan sesuai tindakan pengguna.
intercom|Pesan dan dukungan pelanggan.
zendesk|Layanan bantuan dan tiket.
freshdesk|Layanan bantuan dan tiket.
crisp|Chat langsung dan kotak masuk bersama.
attio|CRM yang fleksibel.
close|CRM untuk tim penjualan.
beehiiv|Platform buletin.
shopify|Toko online: produk, keranjang, dan pesanan.
woocommerce|Toko WordPress.
bigcommerce|Platform toko online.
gumroad|Jual produk digital dengan mudah.
ecwid|Toko untuk ditambahkan ke situs mana pun.
printful|Cetak sesuai pesanan dan dropshipping.
printify|Cetak sesuai pesanan.
shippo|Label dan tarif pengiriman.
easypost|Pengiriman dengan banyak kurir.
sendcloud|Pengiriman untuk toko Eropa.
snipcart|Keranjang untuk situs mana pun.
etsy|Daftar produk toko Etsy Anda.
medusa|Backend toko sumber terbuka.
swell|Toko tanpa tampilan bawaan.
notion|Halaman dan basis data sebagai isi aplikasi Anda.
airtable|Tabel sekaligus basis data untuk data Anda.
google-sheets|Baca dan tulis lembar kerja.
google-calendar|Baca dan tambah acara kalender.
calendly|Tautan pemesanan dan janji temu.
cal-com|Penjadwalan sumber terbuka.
trello|Papan, daftar, dan kartu.
asana|Tugas dan proyek.
linear|Isu untuk tim produk.
jira|Isu dan proyek dari Atlassian.
clickup|Tugas, dokumen, dan target.
monday|Papan kerja.
todoist|Daftar tugas.
typeform|Formulir dan survei.
tally|Formulir gratis.
zapier-webhook|Mulai Zap dari aplikasi Anda.
make-webhook|Mulai skenario Make dari aplikasi Anda.
n8n-webhook|Mulai alur kerja n8n dari aplikasi Anda.
x|Baca dan terbitkan postingan di X.
meta-graph|Halaman Facebook: postingan dan pesan.
instagram|Tampilkan postingan Anda dan terbitkan foto serta video.
linkedin|Bagikan postingan di LinkedIn.
youtube|Video, kanal, dan daftar putar.
tiktok|Sematkan dan terbitkan video TikTok.
pinterest|Pin dan papan.
reddit|Postingan dan komentar Reddit.
bluesky|Posting di Bluesky.
mastodon|Posting di server Mastodon.
twitch|Siaran, kanal, dan klip.
spotify|Katalog musik, daftar putar, dan pemutar.
cloudinary|Unggah, ubah ukuran, dan kirim gambar serta video.
imagekit|CDN dan pengolahan gambar.
uploadcare|Unggah file dan CDN gambar.
mux|Hosting dan streaming video.
vimeo|Hosting dan pemutar video.
unsplash|Foto gratis berkualitas tinggi.
pexels|Foto dan video gratis.
giphy|GIF dan stiker.
cloudflare-stream|Unggah, encoding, dan putar video.
cloudflare-images|Simpan dan ubah ukuran gambar.
bunny|CDN, penyimpanan, dan video.
tmdb|Data film dan serial TV.
google-analytics|Kunjungan dan peristiwa (GA4).
plausible|Statistik web yang menjaga privasi.
posthog|Analitik produk, rilis bertahap, dan rekaman.
mixpanel|Analitik produk.
amplitude|Analitik produk.
segment|Mengumpulkan peristiwa dan mengirimnya ke alat lain.
sentry|Pelacakan kesalahan.
better-stack|Log dan pemantauan ketersediaan.
umami|Statistik sederhana dan privat.
fathom|Statistik yang mengutamakan privasi.
github|Repositori, isu, dan rilis.
gitlab|Repositori, isu, dan pipeline.
vercel|Penerbitan dan proyek di Vercel.
netlify|Situs dan build di Netlify.
cloudflare-api|Akun Cloudflare Anda sendiri: DNS, Workers AI, dan lainnya.
algolia|Pencarian cepat di konten Anda.
meilisearch|Mesin pencari sumber terbuka.
typesense|Pencarian sumber terbuka yang memaklumi salah ketik.
browserless|Browser tanpa layar: tangkapan layar, PDF, ambil data.
scrapingbee|Mengambil data web dengan proxy.
firecrawl|Mengubah situs menjadi teks bersih untuk AI.
apify|Pengambil data dan otomasi siap pakai.
serpapi|Hasil mesin pencari dalam JSON.
exa|Pencarian web yang dibuat untuk AI.
tavily|API pencarian untuk agen AI.
turnstile|Pemeriksaan anti-bot gratis dan privat untuk formulir.
hcaptcha|Pemeriksaan anti-bot untuk formulir.
recaptcha|Pemeriksaan anti-bot dari Google.
google-login|Klien Google OAuth Anda sendiri: nama aplikasi Anda, tanpa halaman BitPull.
github-login|Aplikasi GitHub OAuth Anda sendiri: nama aplikasi Anda, tanpa halaman BitPull.
deepl|Terjemahan berkualitas tinggi.
google-translate|Terjemahan dalam lebih dari 100 bahasa.
exchangerate-api|Nilai tukar mata uang.
alpha-vantage|Harga saham, valas, dan kripto.
coingecko|Harga dan data pasar kripto.
finnhub|Data dan berita saham secara langsung.
newsapi|Berita utama dari banyak sumber.
hunter|Cari dan periksa alamat email.
zerobounce|Pemeriksaan alamat email.
lob|Kirim surat dan kartu pos lewat pos.
docusign|Tanda tangan elektronik.
pdfmonkey|PDF dari templat.
figma|Desain dan bingkai: tata letak, warna, font, dan teks untuk disalin.
zapier|Google Docs, Drive, Sheets, dan ribuan aplikasi yang Anda aktifkan di Zapier.
canva|Desain dan kit merek: warna, font, teks.
context7|Dokumentasi terbaru pustaka dan framework.
deepwiki|Penjelasan repositori GitHub publik.
cloudflare-docs|Dokumentasi Cloudflare (Workers, D1, R2…).
google-drive|Dokumen, lembar kerja, presentasi, dan file pilihan Anda, dibaca sebagai teks.
astro-docs|Dokumentasi Astro.
stripe+|Produk, harga, dan dokumentasi Stripe.
supabase+|Tabel dan skema proyek Anda.
hubspot+|Kontak, perusahaan, dan transaksi.
notion+|Halaman, basis data, dan catatan: brief, teks, menu, daftar harga.
airtable+|Base dan tabel: produk, harga, daftar untuk ditampilkan.
asana+|Tugas, proyek, dan catatannya.
linear+|Isu, proyek, dan deskripsinya: apa yang dibuat berikutnya.
jira+|Isu Jira dan halaman Confluence.
monday+|Papan, item, dan pembaruan.
sentry+|Kesalahan aplikasi Anda dan tempat terjadinya.
github+|Repositori, file, isu, dan pull request.
vercel+|Proyek, penerbitan, dan lognya.`,
  de: `stripe|Online-Zahlungen, Abos und Rechnungen.
paypal|Bezahlen mit PayPal, Karten und Später bezahlen.
paddle|Offizieller Verkäufer für Software und Abos.
lemonsqueezy|Digitale Produkte und Abos verkaufen, Steuern inklusive.
mollie|Europäische Zahlungen: Karten, iDEAL, Bancontact, SEPA.
square|Zahlungen, Ladenkasse und Online-Checkout.
adyen|Zahlungen für große Unternehmen in vielen Ländern.
braintree|Karten- und Wallet-Zahlungen von PayPal.
razorpay|Zahlungen in Indien: UPI, Karten, Onlinebanking.
mercadopago|Zahlungen in Lateinamerika.
gocardless|Lastschrift und Bankzahlungen.
coinbase-commerce|Zahlungen in Kryptowährungen annehmen.
satispay|Mobiles Bezahlen in Italien und Europa.
klarna|Jetzt kaufen, später bezahlen.
revolut-pay|Online-Zahlungen von Revolut Business.
supabase|Postgres-Datenbank, Anmeldung und Dateien.
firebase|Googles Firestore, Anmeldung und Nachrichten.
neon|Postgres ohne eigenen Server.
planetscale|MySQL und Postgres ohne eigenen Server.
turso|SQLite-Datenbanken nah am Nutzer (libSQL).
upstash-redis|Redis ohne eigenen Server für Caches, Zähler und Warteschlangen.
upstash-qstash|Geplante und verzögerte Aufgaben über HTTP.
convex|Reaktive Datenbank mit Funktionen.
appwrite|Open-Source-Backend: Datenbank, Anmeldung, Dateien.
hasura|Sofort GraphQL auf Ihren Datenbanken.
nhost|Postgres, GraphQL, Anmeldung und Dateien.
pocketbase|Open-Source-Backend in einer Datei.
aws-s3|Dateispeicher bei AWS.
backblaze-b2|Günstiger Dateispeicher.
clerk|Anmeldung und Benutzerverwaltung.
auth0|Anmeldung für Geschäfts-Apps (Okta).
openai|GPT-Modelle, Bilder, Sprache und Embeddings.
anthropic|Claude-Modelle.
google-gemini|Gemini-Modelle für Text, Bilder und Video.
mistral|Europäische offene und kommerzielle Modelle.
groq|Sehr schnelle offene Modelle.
together|Offene Modelle in der Cloud.
fireworks|Offene Modelle mit schnellen Antworten.
replicate|Modelle für Bild, Video und Audio.
huggingface|Tausende offene Modelle nutzen.
cohere|Modelle für Suche, Neusortierung und Chat.
perplexity|Antworten mit Websuche und Quellen.
deepseek|Günstige Modelle für Denken und Chat.
xai|Grok-Modelle.
openrouter|Hunderte Modelle mit einem Schlüssel.
elevenlabs|Natürliche Stimmen und Sprache.
stability|Bilder erstellen und bearbeiten.
deepgram|Sprache zu Text und Sprachagenten.
assemblyai|Transkription und Audioverständnis.
pinecone|Vektordatenbank für KI-Suche.
resend|E-Mails von Ihrer eigenen Domain.
sendgrid|E-Mail-Versand von Twilio.
mailgun|E-Mails senden und empfangen.
postmark|Schnelle Transaktions-E-Mails.
brevo|E-Mail, SMS und Marketing (früher Sendinblue).
mailersend|Transaktions-E-Mails und SMS.
loops|E-Mails für SaaS: Produkt und Marketing.
amazon-ses|Günstige E-Mails bei AWS.
twilio|SMS, Sprache und WhatsApp.
vonage|APIs für SMS, Sprache und Nachrichten.
plivo|SMS und Sprache.
telegram-bot|Telegram-Nachrichten mit einem Bot senden und empfangen.
whatsapp-cloud|WhatsApp-Business-Nachrichten von Meta.
slack-webhook|Nachrichten in einen Slack-Kanal schreiben.
slack-bot|Eine Slack-App, die schreibt und antwortet.
zoom|Meetings anlegen und Aufzeichnungen lesen (mit Ihrer Server-to-Server-OAuth-App).
box|Dateien und Ordner in Box (mit Ihrer App und deren Zugangsdaten).
discord-webhook|Nachrichten in einen Discord-Kanal schreiben.
discord-bot|Ein Discord-Bot mit Slash-Befehlen.
teams-webhook|Nachrichten in einen Teams-Kanal schreiben.
pusher|Echtzeit-Aktualisierungen im Browser.
ably|Nachrichten und Anwesenheit in Echtzeit.
onesignal|Push-Nachrichten, E-Mail und SMS.
google-maps|Karten, Orte, Routen und Koordinaten.
mapbox|Eigene Karten, Koordinaten und Wegbeschreibungen.
here|Karten, Routen und Koordinaten.
tomtom|Karten, Verkehr und Routen.
opencage|Koordinaten weltweit.
geoapify|Karten, Orte und Routen auf OpenStreetMap.
locationiq|Koordinaten und Karten zum kleinen Preis.
what3words|Adressen aus drei Wörtern.
radar|Geozonen, Koordinaten und Adressvorschläge.
openweather|Aktuelles Wetter und Vorhersagen.
weatherapi|Wetter, Vorhersagen und Astronomie.
tomorrow-io|Sehr lokale Wetterdaten.
ipinfo|Land und Stadt zu einer IP-Adresse.
ipgeolocation|Standort, Zeitzone und Währung per IP.
hubspot|CRM: Kontakte, Deals und Formulare.
mailchimp|Newsletter und Zielgruppen.
salesforce|Das größte CRM.
pipedrive|CRM für die Vertriebspipeline.
zoho-crm|Das CRM der Zoho-Suite.
activecampaign|Automatisches E-Mail-Marketing und CRM.
klaviyo|E-Mail und SMS für Online-Shops.
kit|Newsletter für Kreative.
customer-io|Nachrichten je nach Verhalten der Nutzer.
intercom|Kundennachrichten und Support.
zendesk|Kundendienst und Tickets.
freshdesk|Kundendienst und Tickets.
crisp|Live-Chat und gemeinsamer Posteingang.
attio|Flexibles CRM.
close|CRM für Vertriebsteams.
beehiiv|Newsletter-Plattform.
shopify|Online-Shop: Produkte, Warenkorb und Bestellungen.
woocommerce|WordPress-Shops.
bigcommerce|Plattform für Online-Shops.
gumroad|Digitale Produkte einfach verkaufen.
ecwid|Shop für jede Website.
printful|Druck auf Bestellung und Dropshipping.
printify|Druck auf Bestellung.
shippo|Versandetiketten und Tarife.
easypost|Versand mit vielen Paketdiensten.
sendcloud|Versand für europäische Shops.
snipcart|Warenkorb für jede Website.
etsy|Die Angebote Ihres Etsy-Shops.
medusa|Open-Source-Backend für Shops.
swell|Commerce ohne feste Oberfläche.
notion|Seiten und Datenbanken als Inhalt Ihrer App.
airtable|Tabellen-Datenbank für Ihre Daten.
google-sheets|Eine Tabelle lesen und schreiben.
google-calendar|Kalendertermine lesen und hinzufügen.
calendly|Buchungslinks und geplante Termine.
cal-com|Open-Source-Terminplanung.
trello|Boards, Listen und Karten.
asana|Aufgaben und Projekte.
linear|Tickets für Produktteams.
jira|Tickets und Projekte von Atlassian.
clickup|Aufgaben, Dokumente und Ziele.
monday|Arbeitsboards.
todoist|To-do-Listen.
typeform|Formulare und Umfragen.
tally|Kostenlose Formulare.
zapier-webhook|Einen Zap aus Ihrer App starten.
make-webhook|Ein Make-Szenario aus Ihrer App starten.
n8n-webhook|Einen n8n-Workflow aus Ihrer App starten.
x|Beiträge auf X lesen und veröffentlichen.
meta-graph|Facebook-Seiten: Beiträge und Nachrichten.
instagram|Ihre Beiträge zeigen, Fotos und Videos veröffentlichen.
linkedin|Beiträge auf LinkedIn teilen.
youtube|Videos, Kanäle und Playlists.
tiktok|TikTok-Videos einbetten und veröffentlichen.
pinterest|Pins und Pinnwände.
reddit|Beiträge und Kommentare von Reddit.
bluesky|Auf Bluesky posten.
mastodon|Auf einem Mastodon-Server posten.
twitch|Streams, Kanäle und Clips.
spotify|Musikkatalog, Playlists und Player.
cloudinary|Bilder und Videos hochladen, anpassen und ausliefern.
imagekit|Bild-CDN und Umwandlungen.
uploadcare|Datei-Uploads und Bild-CDN.
mux|Video-Hosting und Streaming.
vimeo|Video-Hosting und Player.
unsplash|Kostenlose Fotos in hoher Qualität.
pexels|Kostenlose Fotos und Videos.
giphy|GIFs und Sticker.
cloudflare-stream|Videos hochladen, umwandeln und abspielen.
cloudflare-images|Bilder speichern und anpassen.
bunny|CDN, Speicher und Video.
tmdb|Daten zu Filmen und Serien.
google-analytics|Besuche und Ereignisse (GA4).
plausible|Datenschutzfreundliche Webstatistik.
posthog|Produktanalyse, stufenweise Freigaben und Aufzeichnungen.
mixpanel|Produktanalyse.
amplitude|Produktanalyse.
segment|Sammelt Ereignisse und sendet sie an andere Werkzeuge.
sentry|Fehlerverfolgung.
better-stack|Logs und Verfügbarkeitsüberwachung.
umami|Einfache, private Statistik.
fathom|Statistik mit Datenschutz an erster Stelle.
github|Repositories, Issues und Releases.
gitlab|Repositories, Issues und Pipelines.
vercel|Deployments und Projekte auf Vercel.
netlify|Websites und Builds auf Netlify.
cloudflare-api|Ihr eigenes Cloudflare-Konto: DNS, Workers AI und mehr.
algolia|Schnelle Suche in Ihren Inhalten.
meilisearch|Open-Source-Suchmaschine.
typesense|Open-Source-Suche, die Tippfehler verzeiht.
browserless|Browser ohne Bildschirm: Screenshots, PDFs, Auslesen.
scrapingbee|Webdaten auslesen mit Proxys.
firecrawl|Macht aus Websites sauberen Text für KI.
apify|Fertige Auslese-Programme und Automationen.
serpapi|Suchmaschinenergebnisse als JSON.
exa|Websuche für KI gebaut.
tavily|Such-API für KI-Agenten.
turnstile|Kostenlose, private Bot-Prüfung für Formulare.
hcaptcha|Bot-Prüfung für Formulare.
recaptcha|Googles Bot-Prüfung.
google-login|Ihr eigener Google-OAuth-Client: der Name Ihrer App, ohne BitPull-Seite.
github-login|Ihre eigene GitHub-OAuth-App: der Name Ihrer App, ohne BitPull-Seite.
deepl|Hochwertige Übersetzung.
google-translate|Übersetzung in über 100 Sprachen.
exchangerate-api|Wechselkurse.
alpha-vantage|Kurse von Aktien, Devisen und Kryptowährungen.
coingecko|Kurse und Marktdaten von Kryptowährungen.
finnhub|Börsendaten und Nachrichten in Echtzeit.
newsapi|Schlagzeilen aus vielen Quellen.
hunter|E-Mail-Adressen finden und prüfen.
zerobounce|Prüfung von E-Mail-Adressen.
lob|Briefe und Postkarten per Post senden.
docusign|Elektronische Unterschriften.
pdfmonkey|PDFs aus Vorlagen.
figma|Designs und Frames: Layout, Farben, Schriften und Texte zum Übernehmen.
zapier|Google Docs, Drive, Sheets und Tausende Apps, die Sie in Zapier aktivieren.
canva|Designs und Marken-Kits: Farben, Schriften, Texte.
context7|Aktuelle Dokumentation zu Bibliotheken und Frameworks.
deepwiki|Erklärungen öffentlicher GitHub-Repositories.
cloudflare-docs|Cloudflares Dokumentation (Workers, D1, R2…).
google-drive|Dokumente, Tabellen, Präsentationen und gewählte Dateien, als Text gelesen.
astro-docs|Die Dokumentation von Astro.
stripe+|Produkte, Preise und die Dokumentation von Stripe.
supabase+|Tabellen und Schema Ihrer Projekte.
hubspot+|Kontakte, Firmen und Deals.
notion+|Seiten, Datenbanken und Notizen: Briefings, Texte, Menüs, Preislisten.
airtable+|Bases und Tabellen: Produkte, Preise, Listen zum Anzeigen.
asana+|Aufgaben, Projekte und ihre Notizen.
linear+|Issues, Projekte und Beschreibungen: was als Nächstes gebaut wird.
jira+|Jira-Tickets und Confluence-Seiten.
monday+|Boards, Elemente und Neuigkeiten.
sentry+|Die Fehler Ihrer Apps und wo sie auftreten.
github+|Repositories, Dateien, Issues und Pull Requests.
vercel+|Projekte, Deployments und ihre Logs.`,
  it: `stripe|Pagamenti online, abbonamenti e fatture.
paypal|Pagamento con PayPal, carte e Paga dopo.
paddle|Rivenditore ufficiale per software e abbonamenti.
lemonsqueezy|Vendi prodotti digitali e abbonamenti, tasse comprese.
mollie|Pagamenti europei: carte, iDEAL, Bancontact, SEPA.
square|Pagamenti, cassa in negozio e online.
adyen|Pagamenti per grandi aziende in molti paesi.
braintree|I pagamenti con carta e portafoglio di PayPal.
razorpay|Pagamenti in India: UPI, carte, home banking.
mercadopago|Pagamenti in America Latina.
gocardless|Addebito diretto e pagamenti bancari.
coinbase-commerce|Accetta pagamenti in criptovalute.
satispay|Pagamenti dal telefono in Italia e in Europa.
klarna|Compra ora, paga dopo.
revolut-pay|Pagamenti online di Revolut Business.
supabase|Database Postgres, accesso e file.
firebase|Firestore, accesso e messaggi di Google.
neon|Postgres senza server da gestire.
planetscale|MySQL e Postgres senza server da gestire.
turso|Database SQLite vicini agli utenti (libSQL).
upstash-redis|Redis senza server per cache, contatori e code.
upstash-qstash|Lavori programmati e ritardati via HTTP.
convex|Database reattivo con funzioni.
appwrite|Backend open source: database, accesso, file.
hasura|GraphQL immediato sui tuoi database.
nhost|Postgres, GraphQL, accesso e file.
pocketbase|Backend open source in un solo file.
aws-s3|Spazio per i file su AWS.
backblaze-b2|Spazio per i file a basso costo.
clerk|Accesso e gestione degli utenti.
auth0|Accesso per app aziendali (Okta).
openai|Modelli GPT, immagini, voce ed embedding.
anthropic|Modelli Claude.
google-gemini|Modelli Gemini per testo, immagini e video.
mistral|Modelli europei aperti e commerciali.
groq|Modelli aperti molto veloci.
together|Modelli aperti nel cloud.
fireworks|Modelli aperti con risposte veloci.
replicate|Modelli per immagini, video e audio.
huggingface|Migliaia di modelli aperti da usare.
cohere|Modelli per ricerca, riordino e chat.
perplexity|Risposte con ricerca sul web e fonti.
deepseek|Modelli economici per ragionamento e chat.
xai|Modelli Grok.
openrouter|Centinaia di modelli con una sola chiave.
elevenlabs|Voci naturali e parlato.
stability|Creazione e modifica di immagini.
deepgram|Da voce a testo e agenti vocali.
assemblyai|Trascrizione e comprensione dell'audio.
pinecone|Database vettoriale per la ricerca con l'AI.
resend|Email dal tuo dominio.
sendgrid|Invio di email, di Twilio.
mailgun|Invio e ricezione di email.
postmark|Email di servizio veloci.
brevo|Email, SMS e marketing (ex Sendinblue).
mailersend|Email di servizio e SMS.
loops|Email per SaaS: prodotto e marketing.
amazon-ses|Email a basso costo su AWS.
twilio|SMS, voce e WhatsApp.
vonage|API per SMS, voce e messaggi.
plivo|SMS e voce.
telegram-bot|Invia e ricevi messaggi Telegram con un bot.
whatsapp-cloud|Messaggi WhatsApp Business di Meta.
slack-webhook|Pubblica messaggi in un canale Slack.
slack-bot|Un'app Slack che scrive e risponde.
zoom|Crea riunioni e legge registrazioni (con la tua app Server-to-Server OAuth).
box|File e cartelle in Box (con la tua app a credenziali).
discord-webhook|Pubblica messaggi in un canale Discord.
discord-bot|Un bot Discord con comandi slash.
teams-webhook|Pubblica messaggi in un canale Teams.
pusher|Aggiornamenti in tempo reale nel browser.
ably|Messaggi e presenza in tempo reale.
onesignal|Notifiche push, email e SMS.
google-maps|Mappe, luoghi, percorsi e coordinate.
mapbox|Mappe su misura, coordinate e indicazioni.
here|Mappe, percorsi e coordinate.
tomtom|Mappe, traffico e percorsi.
opencage|Coordinate in tutto il mondo.
geoapify|Mappe, luoghi e percorsi su OpenStreetMap.
locationiq|Coordinate e mappe a basso costo.
what3words|Indirizzi di tre parole.
radar|Aree geografiche, coordinate e indirizzi suggeriti.
openweather|Meteo attuale e previsioni.
weatherapi|Meteo, previsioni e astronomia.
tomorrow-io|Dati meteo molto locali.
ipinfo|Paese e città da un indirizzo IP.
ipgeolocation|Posizione, fuso orario e valuta da un IP.
hubspot|CRM: contatti, trattative e moduli.
mailchimp|Newsletter e pubblico.
salesforce|Il CRM più grande.
pipedrive|CRM per seguire le vendite.
zoho-crm|Il CRM della suite Zoho.
activecampaign|Email marketing automatico e CRM.
klaviyo|Email e SMS per negozi online.
kit|Newsletter per creator.
customer-io|Messaggi in base a ciò che fanno gli utenti.
intercom|Messaggi e assistenza ai clienti.
zendesk|Assistenza clienti e ticket.
freshdesk|Assistenza clienti e ticket.
crisp|Chat dal vivo e posta condivisa.
attio|CRM flessibile.
close|CRM per squadre di vendita.
beehiiv|Piattaforma per newsletter.
shopify|Negozio online: prodotti, carrello e ordini.
woocommerce|Negozi WordPress.
bigcommerce|Piattaforma per negozi online.
gumroad|Vendi prodotti digitali con semplicità.
ecwid|Negozio da aggiungere a qualsiasi sito.
printful|Stampa su richiesta e dropshipping.
printify|Stampa su richiesta.
shippo|Etichette e tariffe di spedizione.
easypost|Spedizioni con molti corrieri.
sendcloud|Spedizioni per negozi europei.
snipcart|Carrello da aggiungere a qualsiasi sito.
etsy|Gli annunci del tuo negozio Etsy.
medusa|Backend open source per negozi.
swell|Commercio senza interfaccia fissa.
notion|Pagine e database come contenuto della tua app.
airtable|Tabelle e database per i tuoi dati.
google-sheets|Leggi e scrivi un foglio di calcolo.
google-calendar|Leggi e aggiungi eventi del calendario.
calendly|Link di prenotazione ed eventi fissati.
cal-com|Appuntamenti, open source.
trello|Bacheche, liste e schede.
asana|Attività e progetti.
linear|Attività per squadre di prodotto.
jira|Attività e progetti di Atlassian.
clickup|Attività, documenti e obiettivi.
monday|Bacheche di lavoro.
todoist|Liste di cose da fare.
typeform|Moduli e sondaggi.
tally|Moduli gratuiti.
zapier-webhook|Avvia uno Zap dalla tua app.
make-webhook|Avvia uno scenario Make dalla tua app.
n8n-webhook|Avvia un flusso n8n dalla tua app.
x|Leggi e pubblica post su X.
meta-graph|Pagine Facebook: post e messaggi.
instagram|Mostra i tuoi post e pubblica foto e video.
linkedin|Condividi post su LinkedIn.
youtube|Video, canali e playlist.
tiktok|Incorpora e pubblica video TikTok.
pinterest|Pin e bacheche.
reddit|Post e commenti di Reddit.
bluesky|Pubblica su Bluesky.
mastodon|Pubblica su un server Mastodon.
twitch|Dirette, canali e clip.
spotify|Catalogo musicale, playlist e lettori.
cloudinary|Caricamento, ridimensionamento e consegna di immagini e video.
imagekit|CDN e trasformazioni per immagini.
uploadcare|Caricamento di file e CDN per immagini.
mux|Hosting e streaming di video.
vimeo|Hosting e lettori video.
unsplash|Foto gratuite di alta qualità.
pexels|Foto e video gratuiti.
giphy|GIF e adesivi.
cloudflare-stream|Caricamento, codifica e riproduzione di video.
cloudflare-images|Archivio e ridimensionamento di immagini.
bunny|CDN, spazio e video.
tmdb|Dati su film e serie TV.
google-analytics|Visite ed eventi (GA4).
plausible|Statistiche web che rispettano la privacy.
posthog|Analisi del prodotto, funzioni a scaglioni e registrazioni.
mixpanel|Analisi del prodotto.
amplitude|Analisi del prodotto.
segment|Raccoglie eventi e li manda ad altri strumenti.
sentry|Controllo degli errori.
better-stack|Log e controllo che il sito sia online.
umami|Statistiche semplici e private.
fathom|Statistiche con la privacy al primo posto.
github|Repository, issue e versioni.
gitlab|Repository, issue e pipeline.
vercel|Pubblicazioni e progetti su Vercel.
netlify|Siti e build su Netlify.
cloudflare-api|Il tuo account Cloudflare: DNS, Workers AI e altro.
algolia|Ricerca veloce nei tuoi contenuti.
meilisearch|Motore di ricerca open source.
typesense|Ricerca open source che tollera gli errori.
browserless|Browser senza schermo: schermate, PDF, raccolta dati.
scrapingbee|Raccolta dati dal web con proxy.
firecrawl|Trasforma i siti in testo pulito per l'AI.
apify|Raccoglitori e automazioni già pronti.
serpapi|Risultati dei motori di ricerca in JSON.
exa|Ricerca web fatta per l'AI.
tavily|API di ricerca per agenti AI.
turnstile|Controllo anti-bot gratuito e privato per i moduli.
hcaptcha|Controllo anti-bot per i moduli.
recaptcha|Il controllo anti-bot di Google.
google-login|Il tuo client OAuth di Google: il nome della tua app, senza pagina BitPull.
github-login|La tua app OAuth di GitHub: il nome della tua app, senza pagina BitPull.
deepl|Traduzioni di alta qualità.
google-translate|Traduzioni in oltre 100 lingue.
exchangerate-api|Tassi di cambio delle valute.
alpha-vantage|Prezzi di azioni, valute e criptovalute.
coingecko|Prezzi e dati di mercato delle criptovalute.
finnhub|Dati e notizie di borsa in tempo reale.
newsapi|Titoli di notizie da molte fonti.
hunter|Trova e verifica indirizzi email.
zerobounce|Controllo degli indirizzi email.
lob|Manda lettere e cartoline per posta.
docusign|Firme elettroniche.
pdfmonkey|PDF da modelli.
figma|Design e frame: impaginazione, colori, caratteri e testi da copiare.
zapier|Google Docs, Drive, Sheets e migliaia di app che abiliti in Zapier.
canva|Design e kit del marchio: colori, caratteri, testi.
context7|Documentazione aggiornata di librerie e framework.
deepwiki|Spiegazioni dei repository pubblici di GitHub.
cloudflare-docs|La documentazione di Cloudflare (Workers, D1, R2…).
google-drive|Documenti, fogli, presentazioni e file che scegli, letti come testo.
astro-docs|La documentazione di Astro.
stripe+|Prodotti, prezzi e la documentazione di Stripe.
supabase+|Le tabelle e lo schema dei tuoi progetti.
hubspot+|Contatti, aziende e trattative.
notion+|Pagine, database e note: brief, testi, menu, listini.
airtable+|Basi e tabelle: prodotti, prezzi, elenchi da mostrare.
asana+|Attività, progetti e le loro note.
linear+|Attività, progetti e descrizioni: cosa costruire dopo.
jira+|Attività di Jira e pagine di Confluence.
monday+|Bacheche, elementi e aggiornamenti.
sentry+|Gli errori delle tue app, con il punto in cui accadono.
github+|Repository, file, issue e pull request.
vercel+|Progetti, pubblicazioni e i loro log.`,
};
