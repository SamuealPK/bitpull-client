/**
 * App connectors of Crea con BitPull (owner's decision, 2026-12-05): outside services a person's PUBLISHED APP uses
 * while it runs (payments, email, AI, maps…), like Lovable's connectors. Not the builder's own connectors
 * (apps/agent/src/connectorcatalog.ts: MCP servers for the AI on the person's computer).
 *
 * The person pastes the service's keys once in /app; they become Cloudflare secrets of the app's own Worker
 * (env.NAME in server/index.js), never readable again (services/coordinator/src/appconnectors.ts).
 *
 * The catalogue lives here so the server (validation, the builder AI's prompt) and the browser (the JSON at
 * /public/app-connectors) use the same list. Names are brand names (never translated); each one-line description
 * is in English, and the page adds a translated line for its category.
 */

export const APP_CONNECTOR_CATEGORIES = ["pay", "backend", "ai", "msg", "maps", "crm", "shop", "work", "social", "media", "analytics", "dev", "other"] as const;
export type AppConnectorCategory = (typeof APP_CONNECTOR_CATEGORIES)[number];
/** How the service is reached: an API key, an access/bot token, a webhook address, or a client id and secret. */
export type AppConnectorAuth = "key" | "token" | "webhook" | "client";

export interface AppConnectorSecret {
  name: string;
  optional?: boolean;
  /** Made to be seen in web pages (Stripe's publishable key, Supabase's anon key, a site key, a measurement id…): the
   * builder AI may write its value in front-end code, and a plain site (no server) can use it. Marked "+" below. */
  public?: boolean;
}
export interface AppConnector {
  id: string;
  name: string;
  category: AppConnectorCategory;
  /** Brand colour for the letter icon (no logos are copied). */
  color: string;
  website: string;
  /** The service's API docs, where its keys are explained. */
  docs: string;
  auth: AppConnectorAuth;
  secrets: AppConnectorSecret[];
  /** One line, in English. */
  description: string;
  /** For the builder AI: how the app's server uses it (fetch only: no npm packages on the app's server). */
  hint: string;
}

/** Secret names: what env.NAME accepts, upper case. */
export const APP_SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Names the app's Worker already has from BitPull (appbackend.ts, the AI Gateway): never a connector's. */
export const RESERVED_SECRET_NAMES = new Set(["ASSETS", "DB", "FILES", "AUTH_SECRET", "SITE_ID", "BITPULL_URL"]);
export const reservedSecretName = (name: string) => RESERVED_SECRET_NAMES.has(name) || name.startsWith("BITPULL_");
/** Cloudflare keeps a secret up to 5 KiB; a project has room for many, but not unlimited. */
export const APP_CONNECTOR_LIMITS = { valueBytes: 5 * 1024, secretsPerConnector: 10, secretsPerProject: 60, customPerProject: 20, labelChars: 60 };

type Row = [id: string, name: string, color: string, website: string, docs: string, auth: AppConnectorAuth, secrets: string, description: string, hint: string];
const make = (category: AppConnectorCategory, rows: Row[]): AppConnector[] =>
  rows.map(([id, name, color, website, docs, auth, secrets, description, hint]) => ({
    id,
    name,
    category,
    color,
    website,
    docs,
    auth,
    secrets: secrets.split(",").map((raw) => {
      const pub = raw.endsWith("+");
      const s = pub ? raw.slice(0, -1) : raw;
      const opt = s.endsWith("?");
      return { name: opt ? s.slice(0, -1) : s, ...(opt ? { optional: true } : {}), ...(pub ? { public: true } : {}) };
    }),
    description,
    hint,
  }));
const bearer = (base: string, key: string) => `fetch("${base}", { headers: { authorization: \`Bearer \${env.${key}}\` } })`;
const hook = (key: string, body: string) => `POST JSON ${body} to env.${key} with fetch (the address itself is the secret).`;

export const APP_CONNECTORS: AppConnector[] = [
  ...make("pay", [
    ["stripe", "Stripe", "#635bff", "https://stripe.com", "https://docs.stripe.com/keys", "key", "STRIPE_SECRET_KEY,STRIPE_WEBHOOK_SECRET?,STRIPE_PUBLISHABLE_KEY?+", "Online payments, subscriptions and invoices.", `Form-encoded POST https://api.stripe.com/v1/checkout/sessions with "authorization: Bearer env.STRIPE_SECRET_KEY"; check webhooks (Stripe-Signature, HMAC-SHA256 of "t.payload") with env.STRIPE_WEBHOOK_SECRET using crypto.subtle.`],
    ["paypal", "PayPal", "#003087", "https://www.paypal.com", "https://developer.paypal.com/api/rest/", "client", "PAYPAL_CLIENT_ID+,PAYPAL_CLIENT_SECRET,PAYPAL_ENV?", "Checkout with PayPal, cards and Pay Later.", "Get a token: POST https://api-m.paypal.com/v1/oauth2/token (Basic CLIENT_ID:CLIENT_SECRET, grant_type=client_credentials; api-m.sandbox.paypal.com when env.PAYPAL_ENV is 'sandbox'), then /v2/checkout/orders."],
    ["paddle", "Paddle", "#ffd700", "https://www.paddle.com", "https://developer.paddle.com/api-reference/overview", "key", "PADDLE_API_KEY,PADDLE_WEBHOOK_SECRET?", "Merchant of record for software and subscriptions.", `${bearer("https://api.paddle.com/transactions", "PADDLE_API_KEY")}; check Paddle-Signature with env.PADDLE_WEBHOOK_SECRET.`],
    ["lemonsqueezy", "Lemon Squeezy", "#ffc233", "https://www.lemonsqueezy.com", "https://docs.lemonsqueezy.com/api", "key", "LEMONSQUEEZY_API_KEY,LEMONSQUEEZY_WEBHOOK_SECRET?", "Sell digital products and subscriptions, taxes handled.", `${bearer("https://api.lemonsqueezy.com/v1/checkouts", "LEMONSQUEEZY_API_KEY")} with accept: application/vnd.api+json; X-Signature is an HMAC-SHA256 of the body with the webhook secret.`],
    ["mollie", "Mollie", "#000000", "https://www.mollie.com", "https://docs.mollie.com/reference/overview", "key", "MOLLIE_API_KEY", "European payments: cards, iDEAL, Bancontact, SEPA.", `${bearer("https://api.mollie.com/v2/payments", "MOLLIE_API_KEY")} (POST amount, description, redirectUrl, webhookUrl).`],
    ["square", "Square", "#006aff", "https://squareup.com", "https://developer.squareup.com/reference/square", "token", "SQUARE_ACCESS_TOKEN,SQUARE_LOCATION_ID?", "Payments, point of sale and online checkout.", `${bearer("https://connect.squareup.com/v2/online-checkout/payment-links", "SQUARE_ACCESS_TOKEN")} with header Square-Version.`],
    ["adyen", "Adyen", "#0abf53", "https://www.adyen.com", "https://docs.adyen.com/api-explorer/", "key", "ADYEN_API_KEY,ADYEN_MERCHANT_ACCOUNT,ADYEN_HMAC_KEY?", "Enterprise payments in many countries.", "POST https://checkout-test.adyen.com/v71/sessions (live: your live prefix) with header x-API-key: env.ADYEN_API_KEY."],
    ["braintree", "Braintree", "#202020", "https://www.braintreepayments.com", "https://developer.paypal.com/braintree/graphql/", "client", "BRAINTREE_PUBLIC_KEY,BRAINTREE_PRIVATE_KEY,BRAINTREE_MERCHANT_ID", "PayPal's card and wallet payments.", "GraphQL POST https://payments.braintree-api.com/graphql with Basic PUBLIC_KEY:PRIVATE_KEY and Braintree-Version header."],
    ["razorpay", "Razorpay", "#0c2451", "https://razorpay.com", "https://razorpay.com/docs/api/", "client", "RAZORPAY_KEY_ID,RAZORPAY_KEY_SECRET,RAZORPAY_WEBHOOK_SECRET?", "Payments in India: UPI, cards, netbanking.", "POST https://api.razorpay.com/v1/orders with Basic KEY_ID:KEY_SECRET; verify payment signatures with HMAC-SHA256."],
    ["mercadopago", "Mercado Pago", "#00b1ea", "https://www.mercadopago.com", "https://www.mercadopago.com/developers/en/reference", "token", "MERCADOPAGO_ACCESS_TOKEN", "Payments in Latin America.", bearer("https://api.mercadopago.com/checkout/preferences", "MERCADOPAGO_ACCESS_TOKEN") + " (POST items, back_urls)."],
    ["gocardless", "GoCardless", "#1c1b18", "https://gocardless.com", "https://developer.gocardless.com/api-reference", "token", "GOCARDLESS_ACCESS_TOKEN,GOCARDLESS_WEBHOOK_SECRET?", "Direct debit and bank payments.", `${bearer("https://api.gocardless.com/billing_requests", "GOCARDLESS_ACCESS_TOKEN")} with GoCardless-Version header.`],
    ["coinbase-commerce", "Coinbase Commerce", "#0052ff", "https://www.coinbase.com/commerce", "https://docs.cdp.coinbase.com/commerce/docs/welcome", "key", "COINBASE_COMMERCE_API_KEY,COINBASE_COMMERCE_WEBHOOK_SECRET?", "Accept crypto payments.", "POST https://api.commerce.coinbase.com/charges with header X-CC-Api-Key: env.COINBASE_COMMERCE_API_KEY."],
    ["satispay", "Satispay", "#f94c43", "https://www.satispay.com", "https://developers.satispay.com/", "key", "SATISPAY_KEY_ID,SATISPAY_PRIVATE_KEY", "Mobile payments in Italy and Europe.", "Signed requests (RSA-SHA256 signature of the request) to https://authservices.satispay.com/g_business/v1/payments; sign with crypto.subtle."],
    ["klarna", "Klarna", "#ffb3c7", "https://www.klarna.com", "https://docs.klarna.com/api/", "client", "KLARNA_USERNAME,KLARNA_PASSWORD", "Buy now, pay later.", "POST https://api.klarna.com/payments/v1/sessions (playground: api.playground.klarna.com) with Basic USERNAME:PASSWORD."],
    ["revolut-pay", "Revolut Pay", "#191c1f", "https://www.revolut.com/business/online-payments", "https://developer.revolut.com/docs/merchant/merchant-api", "key", "REVOLUT_SECRET_KEY", "Revolut Business online payments.", bearer("https://merchant.revolut.com/api/orders", "REVOLUT_SECRET_KEY") + " (POST amount, currency)."],
  ]),
  ...make("backend", [
    ["supabase", "Supabase", "#3ecf8e", "https://supabase.com", "https://supabase.com/docs/guides/api", "key", "SUPABASE_URL+,SUPABASE_SERVICE_ROLE_KEY,SUPABASE_ANON_KEY?+", "Postgres database, auth and storage.", "fetch(`${env.SUPABASE_URL}/rest/v1/TABLE?select=*`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } }); the service key bypasses row security: check the user on the server."],
    ["firebase", "Firebase", "#ffca28", "https://firebase.google.com", "https://firebase.google.com/docs/reference/rest", "key", "FIREBASE_PROJECT_ID+,FIREBASE_SERVICE_ACCOUNT,FIREBASE_WEB_API_KEY?+", "Google's Firestore, auth and messaging.", "Sign a JWT with the service account JSON (env.FIREBASE_SERVICE_ACCOUNT, RS256 with crypto.subtle), exchange it at https://oauth2.googleapis.com/token, then call https://firestore.googleapis.com/v1/projects/ID/databases/(default)/documents."],
    ["neon", "Neon", "#00e599", "https://neon.tech", "https://neon.tech/docs/serverless/serverless-driver", "key", "DATABASE_URL", "Serverless Postgres.", "POST the SQL to Neon's HTTP endpoint https://HOST/sql with headers Neon-Connection-String: env.DATABASE_URL and a JSON body {query, params}."],
    ["planetscale", "PlanetScale", "#000000", "https://planetscale.com", "https://planetscale.com/docs", "key", "DATABASE_HOST,DATABASE_USERNAME,DATABASE_PASSWORD", "Serverless MySQL and Postgres.", "Use the HTTP API of the database (POST https://env.DATABASE_HOST/psdb.v1alpha1.Database/Execute with Basic USERNAME:PASSWORD and {query})."],
    ["turso", "Turso", "#4ff8d2", "https://turso.tech", "https://docs.turso.tech/sdk/http/reference", "token", "TURSO_DATABASE_URL,TURSO_AUTH_TOKEN", "Edge SQLite databases (libSQL).", "POST `${env.TURSO_DATABASE_URL.replace('libsql://','https://')}/v2/pipeline` with Bearer env.TURSO_AUTH_TOKEN and {requests:[{type:'execute',stmt:{sql,args}}]}."],
    ["upstash-redis", "Upstash Redis", "#00e9a3", "https://upstash.com", "https://upstash.com/docs/redis/features/restapi", "token", "UPSTASH_REDIS_REST_URL,UPSTASH_REDIS_REST_TOKEN", "Serverless Redis for caches, counters and queues.", "fetch(`${env.UPSTASH_REDIS_REST_URL}/set/key/value`, { headers: { authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}` } }) (or POST a command array)."],
    ["upstash-qstash", "Upstash QStash", "#00e9a3", "https://upstash.com/docs/qstash", "https://upstash.com/docs/qstash/api/publish", "token", "QSTASH_TOKEN,QSTASH_CURRENT_SIGNING_KEY?,QSTASH_NEXT_SIGNING_KEY?", "Scheduled and delayed jobs over HTTP.", "POST https://qstash.upstash.io/v2/publish/DESTINATION_URL with Bearer env.QSTASH_TOKEN; verify the Upstash-Signature JWT with the signing keys."],
    ["convex", "Convex", "#ee342f", "https://www.convex.dev", "https://docs.convex.dev/http-api/", "key", "CONVEX_URL,CONVEX_DEPLOY_KEY?", "Reactive backend database with functions.", "POST `${env.CONVEX_URL}/api/query` or /api/mutation with {path, args, format:'json'}."],
    ["appwrite", "Appwrite", "#fd366e", "https://appwrite.io", "https://appwrite.io/docs/apis/rest", "key", "APPWRITE_ENDPOINT,APPWRITE_PROJECT_ID,APPWRITE_API_KEY", "Open-source backend: database, auth, storage.", "fetch(`${env.APPWRITE_ENDPOINT}/databases/...`, { headers: { 'X-Appwrite-Project': env.APPWRITE_PROJECT_ID, 'X-Appwrite-Key': env.APPWRITE_API_KEY } })."],
    ["hasura", "Hasura", "#1eb4d4", "https://hasura.io", "https://hasura.io/docs/", "key", "HASURA_GRAPHQL_URL,HASURA_ADMIN_SECRET", "Instant GraphQL on your databases.", "POST env.HASURA_GRAPHQL_URL with header x-hasura-admin-secret: env.HASURA_ADMIN_SECRET and {query, variables}."],
    ["nhost", "Nhost", "#0052cd", "https://nhost.io", "https://docs.nhost.io/", "key", "NHOST_GRAPHQL_URL,NHOST_ADMIN_SECRET", "Postgres, GraphQL, auth and storage.", "POST env.NHOST_GRAPHQL_URL with x-hasura-admin-secret: env.NHOST_ADMIN_SECRET."],
    ["pocketbase", "PocketBase", "#16161a", "https://pocketbase.io", "https://pocketbase.io/docs/api-records/", "token", "POCKETBASE_URL,POCKETBASE_ADMIN_TOKEN", "Open-source backend in one file.", "fetch(`${env.POCKETBASE_URL}/api/collections/NAME/records`, { headers: { authorization: env.POCKETBASE_ADMIN_TOKEN } })."],
    ["aws-s3", "Amazon S3", "#e25444", "https://aws.amazon.com/s3/", "https://docs.aws.amazon.com/AmazonS3/latest/API/Welcome.html", "client", "AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_REGION,S3_BUCKET", "File storage on AWS.", "Sign requests with AWS Signature V4 (crypto.subtle HMAC-SHA256) to https://BUCKET.s3.REGION.amazonaws.com/KEY. env.FILES (BitPull's included storage) is simpler when it is enough."],
    ["backblaze-b2", "Backblaze B2", "#e21e29", "https://www.backblaze.com/cloud-storage", "https://www.backblaze.com/apidocs/introduction-to-the-b2-native-api", "client", "B2_KEY_ID,B2_APPLICATION_KEY,B2_BUCKET_ID", "Low-cost file storage.", "GET https://api.backblazeb2.com/b2api/v3/b2_authorize_account with Basic KEY_ID:APPLICATION_KEY, then use the returned apiUrl and token."],
    ["clerk", "Clerk", "#6c47ff", "https://clerk.com", "https://clerk.com/docs/reference/backend-api", "key", "CLERK_SECRET_KEY,CLERK_PUBLISHABLE_KEY?+", "Sign-in and user management.", `${bearer("https://api.clerk.com/v1/users", "CLERK_SECRET_KEY")}. BitPull's own sign-in (/auth/*) is already included.`],
    ["auth0", "Auth0", "#eb5424", "https://auth0.com", "https://auth0.com/docs/api", "client", "AUTH0_DOMAIN+,AUTH0_CLIENT_ID+,AUTH0_CLIENT_SECRET", "Sign-in for business apps (Okta).", "POST https://env.AUTH0_DOMAIN/oauth/token (client_credentials) for the Management API; BitPull's own sign-in (/auth/*) is already included."],
  ]),
  ...make("ai", [
    ["openai", "OpenAI", "#10a37f", "https://openai.com", "https://platform.openai.com/docs/api-reference", "key", "OPENAI_API_KEY", "GPT models, images, speech and embeddings.", `POST https://api.openai.com/v1/chat/completions with "authorization: Bearer env.OPENAI_API_KEY" and {model, messages}.`],
    ["anthropic", "Anthropic", "#d97757", "https://www.anthropic.com", "https://docs.anthropic.com/en/api/messages", "key", "ANTHROPIC_API_KEY", "Claude models.", "POST https://api.anthropic.com/v1/messages with headers x-api-key: env.ANTHROPIC_API_KEY, anthropic-version: 2023-06-01 and {model, max_tokens, messages}."],
    ["google-gemini", "Google Gemini", "#4285f4", "https://ai.google.dev", "https://ai.google.dev/api", "key", "GEMINI_API_KEY", "Gemini models for text, images and video.", "POST https://generativelanguage.googleapis.com/v1beta/models/MODEL:generateContent with header x-goog-api-key: env.GEMINI_API_KEY."],
    ["mistral", "Mistral AI", "#fa520f", "https://mistral.ai", "https://docs.mistral.ai/api/", "key", "MISTRAL_API_KEY", "European open and commercial models.", `${bearer("https://api.mistral.ai/v1/chat/completions", "MISTRAL_API_KEY")} (POST, OpenAI-style body).`],
    ["groq", "Groq", "#f55036", "https://groq.com", "https://console.groq.com/docs/api-reference", "key", "GROQ_API_KEY", "Very fast open-model inference.", `${bearer("https://api.groq.com/openai/v1/chat/completions", "GROQ_API_KEY")} (POST, OpenAI-style body).`],
    ["together", "Together AI", "#0f6fff", "https://www.together.ai", "https://docs.together.ai/reference", "key", "TOGETHER_API_KEY", "Open models in the cloud.", `${bearer("https://api.together.xyz/v1/chat/completions", "TOGETHER_API_KEY")} (POST, OpenAI-style body).`],
    ["fireworks", "Fireworks AI", "#6720ff", "https://fireworks.ai", "https://docs.fireworks.ai/api-reference", "key", "FIREWORKS_API_KEY", "Fast open-model inference.", `${bearer("https://api.fireworks.ai/inference/v1/chat/completions", "FIREWORKS_API_KEY")} (POST, OpenAI-style body).`],
    ["replicate", "Replicate", "#000000", "https://replicate.com", "https://replicate.com/docs/reference/http", "token", "REPLICATE_API_TOKEN", "Run image, video and audio models.", `${bearer("https://api.replicate.com/v1/models/OWNER/NAME/predictions", "REPLICATE_API_TOKEN")} (POST {input}, header Prefer: wait).`],
    ["huggingface", "Hugging Face", "#ffd21e", "https://huggingface.co", "https://huggingface.co/docs/inference-providers", "token", "HF_TOKEN", "Inference on thousands of open models.", `${bearer("https://router.huggingface.co/v1/chat/completions", "HF_TOKEN")} (POST, OpenAI-style body).`],
    ["cohere", "Cohere", "#39594d", "https://cohere.com", "https://docs.cohere.com/reference/about", "key", "COHERE_API_KEY", "Models for search, rerank and chat.", `${bearer("https://api.cohere.com/v2/chat", "COHERE_API_KEY")} (POST {model, messages}).`],
    ["perplexity", "Perplexity", "#20808d", "https://www.perplexity.ai", "https://docs.perplexity.ai/", "key", "PERPLEXITY_API_KEY", "Answers with web search and sources.", `${bearer("https://api.perplexity.ai/chat/completions", "PERPLEXITY_API_KEY")} (POST, OpenAI-style body).`],
    ["deepseek", "DeepSeek", "#4d6bfe", "https://www.deepseek.com", "https://api-docs.deepseek.com/", "key", "DEEPSEEK_API_KEY", "Low-cost reasoning and chat models.", `${bearer("https://api.deepseek.com/chat/completions", "DEEPSEEK_API_KEY")} (POST, OpenAI-style body).`],
    ["xai", "xAI Grok", "#000000", "https://x.ai", "https://docs.x.ai/docs/api-reference", "key", "XAI_API_KEY", "Grok models.", `${bearer("https://api.x.ai/v1/chat/completions", "XAI_API_KEY")} (POST, OpenAI-style body).`],
    ["openrouter", "OpenRouter", "#6467f2", "https://openrouter.ai", "https://openrouter.ai/docs/api-reference/overview", "key", "OPENROUTER_API_KEY", "Hundreds of models behind one key.", `${bearer("https://openrouter.ai/api/v1/chat/completions", "OPENROUTER_API_KEY")} (POST, OpenAI-style body).`],
    ["elevenlabs", "ElevenLabs", "#000000", "https://elevenlabs.io", "https://elevenlabs.io/docs/api-reference", "key", "ELEVENLABS_API_KEY", "Natural voices and speech.", "POST https://api.elevenlabs.io/v1/text-to-speech/VOICE_ID with header xi-api-key: env.ELEVENLABS_API_KEY; the answer is audio."],
    ["stability", "Stability AI", "#8a2be2", "https://stability.ai", "https://platform.stability.ai/docs/api-reference", "key", "STABILITY_API_KEY", "Image generation and editing.", "POST multipart to https://api.stability.ai/v2beta/stable-image/generate/core with Bearer env.STABILITY_API_KEY."],
    ["deepgram", "Deepgram", "#13ef93", "https://deepgram.com", "https://developers.deepgram.com/reference", "key", "DEEPGRAM_API_KEY", "Speech to text and voice agents.", "POST audio to https://api.deepgram.com/v1/listen with header authorization: Token env.DEEPGRAM_API_KEY."],
    ["assemblyai", "AssemblyAI", "#2545d3", "https://www.assemblyai.com", "https://www.assemblyai.com/docs/api-reference", "key", "ASSEMBLYAI_API_KEY", "Transcription and audio understanding.", "POST https://api.assemblyai.com/v2/transcript with header authorization: env.ASSEMBLYAI_API_KEY and {audio_url}."],
    ["pinecone", "Pinecone", "#000000", "https://www.pinecone.io", "https://docs.pinecone.io/reference/api/introduction", "key", "PINECONE_API_KEY,PINECONE_INDEX_HOST", "Vector database for AI search.", "POST https://env.PINECONE_INDEX_HOST/query with header Api-Key: env.PINECONE_API_KEY."],
  ]),
  ...make("msg", [
    ["resend", "Resend", "#000000", "https://resend.com", "https://resend.com/docs/api-reference/introduction", "key", "RESEND_API_KEY", "Email from your own domain.", `POST https://api.resend.com/emails with Bearer env.RESEND_API_KEY and {from, to, subject, html}. BitPull's sendEmail (included) needs no key.`],
    ["sendgrid", "SendGrid", "#1a82e2", "https://sendgrid.com", "https://www.twilio.com/docs/sendgrid/api-reference", "key", "SENDGRID_API_KEY", "Email delivery by Twilio.", `${bearer("https://api.sendgrid.com/v3/mail/send", "SENDGRID_API_KEY")} (POST personalizations, from, subject, content).`],
    ["mailgun", "Mailgun", "#f06b66", "https://www.mailgun.com", "https://documentation.mailgun.com/docs/mailgun/api-reference/", "key", "MAILGUN_API_KEY,MAILGUN_DOMAIN,MAILGUN_REGION?", "Email sending and receiving.", "POST form data to https://api.mailgun.net/v3/env.MAILGUN_DOMAIN/messages (api.eu.mailgun.net for EU) with Basic api:MAILGUN_API_KEY."],
    ["postmark", "Postmark", "#ffde00", "https://postmarkapp.com", "https://postmarkapp.com/developer", "token", "POSTMARK_SERVER_TOKEN", "Fast transactional email.", "POST https://api.postmarkapp.com/email with header X-Postmark-Server-Token: env.POSTMARK_SERVER_TOKEN."],
    ["brevo", "Brevo", "#0b996e", "https://www.brevo.com", "https://developers.brevo.com/reference", "key", "BREVO_API_KEY", "Email, SMS and marketing (ex Sendinblue).", "POST https://api.brevo.com/v3/smtp/email with header api-key: env.BREVO_API_KEY."],
    ["mailersend", "MailerSend", "#4f46e5", "https://www.mailersend.com", "https://developers.mailersend.com/", "token", "MAILERSEND_API_TOKEN", "Transactional email and SMS.", `${bearer("https://api.mailersend.com/v1/email", "MAILERSEND_API_TOKEN")} (POST from, to, subject, html).`],
    ["loops", "Loops", "#ff6b00", "https://loops.so", "https://loops.so/docs/api-reference", "key", "LOOPS_API_KEY", "Email for SaaS: product and marketing.", `${bearer("https://app.loops.so/api/v1/transactional", "LOOPS_API_KEY")} (POST transactionalId, email, dataVariables).`],
    ["amazon-ses", "Amazon SES", "#dd344c", "https://aws.amazon.com/ses/", "https://docs.aws.amazon.com/ses/latest/APIReference-V2/Welcome.html", "client", "AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_REGION", "Low-cost email on AWS.", "POST https://email.REGION.amazonaws.com/v2/email/outbound-emails signed with AWS Signature V4 (crypto.subtle)."],
    ["twilio", "Twilio", "#f22f46", "https://www.twilio.com", "https://www.twilio.com/docs/usage/api", "client", "TWILIO_ACCOUNT_SID,TWILIO_AUTH_TOKEN,TWILIO_FROM_NUMBER?", "SMS, voice and WhatsApp.", "POST form data (To, From, Body) to https://api.twilio.com/2010-04-01/Accounts/SID/Messages.json with Basic ACCOUNT_SID:AUTH_TOKEN."],
    ["vonage", "Vonage", "#000000", "https://www.vonage.com", "https://developer.vonage.com/en/api/messages", "client", "VONAGE_API_KEY,VONAGE_API_SECRET", "SMS, voice and messaging APIs.", "POST https://api.nexmo.com/v1/messages with Basic API_KEY:API_SECRET."],
    ["plivo", "Plivo", "#18b26a", "https://www.plivo.com", "https://www.plivo.com/docs/messaging/api/", "client", "PLIVO_AUTH_ID,PLIVO_AUTH_TOKEN", "SMS and voice.", "POST https://api.plivo.com/v1/Account/AUTH_ID/Message/ with Basic AUTH_ID:AUTH_TOKEN."],
    ["telegram-bot", "Telegram Bot", "#26a5e4", "https://telegram.org", "https://core.telegram.org/bots/api", "token", "TELEGRAM_BOT_TOKEN,TELEGRAM_CHAT_ID?", "Send and receive Telegram messages with a bot.", "POST https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage with {chat_id, text}; for incoming messages call setWebhook to /api/telegram with a secret_token."],
    ["whatsapp-cloud", "WhatsApp Cloud API", "#25d366", "https://business.whatsapp.com", "https://developers.facebook.com/docs/whatsapp/cloud-api", "token", "WHATSAPP_TOKEN,WHATSAPP_PHONE_NUMBER_ID,WHATSAPP_VERIFY_TOKEN?,WHATSAPP_APP_SECRET?", "WhatsApp Business messages from Meta.", "POST https://graph.facebook.com/v21.0/PHONE_NUMBER_ID/messages with Bearer env.WHATSAPP_TOKEN; the webhook (GET hub.verify_token, POST X-Hub-Signature-256) at /api/whatsapp."],
    ["slack-webhook", "Slack (webhook)", "#4a154b", "https://slack.com", "https://api.slack.com/messaging/webhooks", "webhook", "SLACK_WEBHOOK_URL", "Post messages to a Slack channel.", hook("SLACK_WEBHOOK_URL", "{text}")],
    ["slack-bot", "Slack (bot)", "#4a154b", "https://slack.com", "https://api.slack.com/web", "token", "SLACK_BOT_TOKEN,SLACK_SIGNING_SECRET?", "A Slack app that posts and answers.", `${bearer("https://slack.com/api/chat.postMessage", "SLACK_BOT_TOKEN")} (POST {channel, text}); verify events with the signing secret.`],
    // Zoom and Box (gap analysis, 2026-12-11): the person's own app in Zoom (Server-to-Server OAuth) and in Box (client credentials), so no BitPull registration is needed.
    ["zoom", "Zoom", "#0b5cff", "https://zoom.us", "https://developers.zoom.us/docs/internal-apps/s2s-oauth/", "client", "ZOOM_ACCOUNT_ID,ZOOM_CLIENT_ID,ZOOM_CLIENT_SECRET", "Create meetings and read recordings (your own Server-to-Server OAuth app).", "Token: POST https://zoom.us/oauth/token?grant_type=account_credentials&account_id=env.ZOOM_ACCOUNT_ID with Basic auth (client id:secret); then https://api.zoom.us/v2/users/me/meetings with Bearer."],
    ["box", "Box", "#0061d5", "https://www.box.com", "https://developer.box.com/guides/authentication/client-credentials/", "client", "BOX_CLIENT_ID,BOX_CLIENT_SECRET,BOX_ENTERPRISE_ID", "Files and folders in Box (your own app with client credentials).", "Token: POST https://api.box.com/oauth2/token with grant_type=client_credentials, client_id, client_secret, box_subject_type=enterprise, box_subject_id=env.BOX_ENTERPRISE_ID; then https://api.box.com/2.0/folders/0/items with Bearer."],
    ["discord-webhook", "Discord (webhook)", "#5865f2", "https://discord.com", "https://discord.com/developers/docs/resources/webhook", "webhook", "DISCORD_WEBHOOK_URL", "Post messages to a Discord channel.", hook("DISCORD_WEBHOOK_URL", "{content}")],
    ["discord-bot", "Discord (bot)", "#5865f2", "https://discord.com", "https://discord.com/developers/docs/intro", "token", "DISCORD_BOT_TOKEN,DISCORD_PUBLIC_KEY?", "A Discord bot with slash commands.", "fetch https://discord.com/api/v10/... with header authorization: Bot env.DISCORD_BOT_TOKEN; verify interactions (Ed25519) with env.DISCORD_PUBLIC_KEY."],
    ["teams-webhook", "Microsoft Teams (webhook)", "#5059c9", "https://www.microsoft.com/microsoft-teams", "https://learn.microsoft.com/microsoftteams/platform/webhooks-and-connectors/what-are-webhooks-and-connectors", "webhook", "TEAMS_WEBHOOK_URL", "Post messages to a Teams channel.", hook("TEAMS_WEBHOOK_URL", "an Adaptive Card or {text}")],
    ["pusher", "Pusher Channels", "#300d4f", "https://pusher.com", "https://pusher.com/docs/channels/library_auth_reference/rest-api/", "client", "PUSHER_APP_ID,PUSHER_KEY+,PUSHER_SECRET,PUSHER_CLUSTER+", "Realtime updates in the browser.", "POST https://api-CLUSTER.pusher.com/apps/APP_ID/events with the signed query (HMAC-SHA256 with env.PUSHER_SECRET)."],
    ["ably", "Ably", "#ff5416", "https://ably.com", "https://ably.com/docs/api/rest-api", "key", "ABLY_API_KEY", "Realtime messaging and presence.", "POST https://rest.ably.io/channels/NAME/messages with Basic auth made from env.ABLY_API_KEY (keyName:keySecret)."],
    ["onesignal", "OneSignal", "#e54b4d", "https://onesignal.com", "https://documentation.onesignal.com/reference", "key", "ONESIGNAL_APP_ID+,ONESIGNAL_API_KEY", "Push notifications, email and SMS.", "POST https://api.onesignal.com/notifications with header authorization: Key env.ONESIGNAL_API_KEY and {app_id, contents}."],
  ]),
  ...make("maps", [
    ["google-maps", "Google Maps Platform", "#34a853", "https://mapsplatform.google.com", "https://developers.google.com/maps/documentation", "key", "GOOGLE_MAPS_API_KEY,GOOGLE_MAPS_BROWSER_KEY?+", "Maps, places, routes and geocoding.", "Server calls: https://maps.googleapis.com/maps/api/geocode/json?address=...&key=env.GOOGLE_MAPS_API_KEY or the Places API (New) with header X-Goog-Api-Key. A map in the page uses env.GOOGLE_MAPS_BROWSER_KEY (a public key the person limits to the site's address)."],
    ["mapbox", "Mapbox", "#4264fb", "https://www.mapbox.com", "https://docs.mapbox.com/api/overview/", "token", "MAPBOX_TOKEN,MAPBOX_PUBLIC_TOKEN?+", "Custom maps, geocoding and directions.", "https://api.mapbox.com/search/geocode/v6/forward?q=...&access_token=env.MAPBOX_TOKEN. Maps in the page use MAPBOX_PUBLIC_TOKEN (a public pk. token)."],
    ["here", "HERE", "#00afaa", "https://www.here.com", "https://www.here.com/docs/", "key", "HERE_API_KEY", "Maps, routing and geocoding.", "https://geocode.search.hereapi.com/v1/geocode?q=...&apiKey=env.HERE_API_KEY."],
    ["tomtom", "TomTom", "#df1b12", "https://developer.tomtom.com", "https://developer.tomtom.com/documentation", "key", "TOMTOM_API_KEY", "Maps, traffic and routing.", "https://api.tomtom.com/search/2/geocode/QUERY.json?key=env.TOMTOM_API_KEY."],
    ["opencage", "OpenCage", "#3fb34f", "https://opencagedata.com", "https://opencagedata.com/api", "key", "OPENCAGE_API_KEY", "Worldwide geocoding.", "https://api.opencagedata.com/geocode/v1/json?q=...&key=env.OPENCAGE_API_KEY."],
    ["geoapify", "Geoapify", "#3b82f6", "https://www.geoapify.com", "https://apidocs.geoapify.com/", "key", "GEOAPIFY_API_KEY", "Maps, places and routing on OpenStreetMap.", "https://api.geoapify.com/v1/geocode/search?text=...&apiKey=env.GEOAPIFY_API_KEY."],
    ["locationiq", "LocationIQ", "#2f80ed", "https://locationiq.com", "https://docs.locationiq.com/", "key", "LOCATIONIQ_API_KEY", "Geocoding and maps at low cost.", "https://us1.locationiq.com/v1/search?q=...&format=json&key=env.LOCATIONIQ_API_KEY."],
    ["what3words", "what3words", "#e11f26", "https://what3words.com", "https://developer.what3words.com/public-api/docs", "key", "W3W_API_KEY", "Three-word addresses.", "https://api.what3words.com/v3/convert-to-coordinates?words=...&key=env.W3W_API_KEY."],
    ["radar", "Radar", "#007aff", "https://radar.com", "https://radar.com/documentation/api", "key", "RADAR_SECRET_KEY", "Geofencing, geocoding and address autocomplete.", "fetch https://api.radar.io/v1/geocode/forward?query=... with header authorization: env.RADAR_SECRET_KEY."],
    ["openweather", "OpenWeather", "#eb6e4b", "https://openweathermap.org", "https://openweathermap.org/api", "key", "OPENWEATHER_API_KEY", "Weather now and forecasts.", "https://api.openweathermap.org/data/2.5/weather?lat=..&lon=..&appid=env.OPENWEATHER_API_KEY&units=metric."],
    ["weatherapi", "WeatherAPI.com", "#2c7be5", "https://www.weatherapi.com", "https://www.weatherapi.com/docs/", "key", "WEATHERAPI_KEY", "Weather, forecasts and astronomy.", "https://api.weatherapi.com/v1/forecast.json?key=env.WEATHERAPI_KEY&q=...."],
    ["tomorrow-io", "Tomorrow.io", "#1a1a2e", "https://www.tomorrow.io", "https://docs.tomorrow.io/reference/welcome", "key", "TOMORROW_API_KEY", "Hyperlocal weather data.", "https://api.tomorrow.io/v4/weather/forecast?location=..&apikey=env.TOMORROW_API_KEY."],
    ["ipinfo", "IPinfo", "#3a76f0", "https://ipinfo.io", "https://ipinfo.io/developers", "token", "IPINFO_TOKEN", "Country and city from an IP address.", "https://ipinfo.io/IP?token=env.IPINFO_TOKEN (the visitor's IP is request.headers.get('cf-connecting-ip'); Cloudflare's request.cf.country is free)."],
    ["ipgeolocation", "IPGeolocation", "#1e88e5", "https://ipgeolocation.io", "https://ipgeolocation.io/documentation.html", "key", "IPGEOLOCATION_API_KEY", "IP location, time zone and currency.", "https://api.ipgeolocation.io/ipgeo?apiKey=env.IPGEOLOCATION_API_KEY&ip=IP."],
  ]),
  ...make("crm", [
    ["hubspot", "HubSpot", "#ff7a59", "https://www.hubspot.com", "https://developers.hubspot.com/docs/api/overview", "token", "HUBSPOT_ACCESS_TOKEN", "CRM: contacts, deals and forms.", `${bearer("https://api.hubapi.com/crm/v3/objects/contacts", "HUBSPOT_ACCESS_TOKEN")} (a private app's token).`],
    ["mailchimp", "Mailchimp", "#ffe01b", "https://mailchimp.com", "https://mailchimp.com/developer/marketing/api/", "key", "MAILCHIMP_API_KEY,MAILCHIMP_AUDIENCE_ID", "Newsletters and audiences.", "POST https://DC.api.mailchimp.com/3.0/lists/AUDIENCE_ID/members (DC is the part after '-' in the key) with Basic any:env.MAILCHIMP_API_KEY."],
    ["salesforce", "Salesforce", "#00a1e0", "https://www.salesforce.com", "https://developer.salesforce.com/docs/apis", "client", "SALESFORCE_INSTANCE_URL,SALESFORCE_CLIENT_ID,SALESFORCE_CLIENT_SECRET", "The biggest CRM.", "Client-credentials token at INSTANCE_URL/services/oauth2/token, then INSTANCE_URL/services/data/v61.0/sobjects/Lead."],
    ["pipedrive", "Pipedrive", "#017737", "https://www.pipedrive.com", "https://developers.pipedrive.com/docs/api/v1", "token", "PIPEDRIVE_API_TOKEN", "Sales pipeline CRM.", "https://api.pipedrive.com/v1/persons?api_token=env.PIPEDRIVE_API_TOKEN (POST to create)."],
    ["zoho-crm", "Zoho CRM", "#e42527", "https://www.zoho.com/crm/", "https://www.zoho.com/crm/developer/docs/api/v7/", "client", "ZOHO_CLIENT_ID,ZOHO_CLIENT_SECRET,ZOHO_REFRESH_TOKEN", "CRM of the Zoho suite.", "Refresh a token at https://accounts.zoho.com/oauth/v2/token, then https://www.zohoapis.com/crm/v7/Leads with header authorization: Zoho-oauthtoken TOKEN."],
    ["activecampaign", "ActiveCampaign", "#356ae6", "https://www.activecampaign.com", "https://developers.activecampaign.com/reference/overview", "key", "ACTIVECAMPAIGN_URL,ACTIVECAMPAIGN_API_KEY", "Email marketing automation and CRM.", "fetch(`${env.ACTIVECAMPAIGN_URL}/api/3/contacts`, { headers: { 'Api-Token': env.ACTIVECAMPAIGN_API_KEY } })."],
    ["klaviyo", "Klaviyo", "#000000", "https://www.klaviyo.com", "https://developers.klaviyo.com/en/reference/api_overview", "key", "KLAVIYO_PRIVATE_KEY", "Email and SMS for online shops.", "POST https://a.klaviyo.com/api/profiles with header authorization: Klaviyo-API-Key env.KLAVIYO_PRIVATE_KEY and revision header."],
    ["kit", "Kit (ConvertKit)", "#fb6970", "https://kit.com", "https://developers.kit.com/", "key", "KIT_API_KEY", "Newsletters for creators.", "POST https://api.kit.com/v4/subscribers with header X-Kit-Api-Key: env.KIT_API_KEY."],
    ["customer-io", "Customer.io", "#7131ff", "https://customer.io", "https://docs.customer.io/api/", "key", "CUSTOMERIO_SITE_ID,CUSTOMERIO_API_KEY,CUSTOMERIO_APP_KEY?", "Messages triggered by what users do.", "PUT https://track.customer.io/api/v1/customers/ID with Basic SITE_ID:API_KEY; transactional email with Bearer APP_KEY."],
    ["intercom", "Intercom", "#1f8ded", "https://www.intercom.com", "https://developers.intercom.com/docs/references/rest-api/api.intercom.io", "token", "INTERCOM_ACCESS_TOKEN", "Customer messaging and support.", `${bearer("https://api.intercom.io/contacts", "INTERCOM_ACCESS_TOKEN")}.`],
    ["zendesk", "Zendesk", "#03363d", "https://www.zendesk.com", "https://developer.zendesk.com/api-reference/", "token", "ZENDESK_SUBDOMAIN,ZENDESK_EMAIL,ZENDESK_API_TOKEN", "Help desk and tickets.", "POST https://SUBDOMAIN.zendesk.com/api/v2/tickets with Basic EMAIL/token:API_TOKEN."],
    ["freshdesk", "Freshdesk", "#25c16f", "https://www.freshworks.com/freshdesk/", "https://developers.freshdesk.com/api/", "key", "FRESHDESK_DOMAIN,FRESHDESK_API_KEY", "Help desk and tickets.", "POST https://DOMAIN.freshdesk.com/api/v2/tickets with Basic API_KEY:X."],
    ["crisp", "Crisp", "#1972f5", "https://crisp.chat", "https://docs.crisp.chat/references/rest-api/v1/", "token", "CRISP_IDENTIFIER,CRISP_KEY,CRISP_WEBSITE_ID+", "Live chat and shared inbox.", "fetch https://api.crisp.chat/v1/website/WEBSITE_ID/... with Basic IDENTIFIER:KEY and X-Crisp-Tier: plugin."],
    ["attio", "Attio", "#000000", "https://attio.com", "https://developers.attio.com/reference", "token", "ATTIO_API_KEY", "Flexible CRM.", `${bearer("https://api.attio.com/v2/objects/people/records", "ATTIO_API_KEY")}.`],
    ["close", "Close", "#0f3b5f", "https://www.close.com", "https://developer.close.com/", "key", "CLOSE_API_KEY", "CRM for sales teams.", "POST https://api.close.com/api/v1/lead/ with Basic API_KEY: (empty password)."],
    ["beehiiv", "beehiiv", "#ffc93c", "https://www.beehiiv.com", "https://developers.beehiiv.com/", "key", "BEEHIIV_API_KEY,BEEHIIV_PUBLICATION_ID", "Newsletter platform.", `POST https://api.beehiiv.com/v2/publications/PUBLICATION_ID/subscriptions with Bearer env.BEEHIIV_API_KEY.`],
  ]),
  ...make("shop", [
    ["shopify", "Shopify", "#95bf47", "https://www.shopify.com", "https://shopify.dev/docs/api", "token", "SHOPIFY_STORE_DOMAIN+,SHOPIFY_STOREFRONT_TOKEN?+,SHOPIFY_ADMIN_TOKEN?", "Online store: products, cart and orders.", "Storefront GraphQL: POST https://STORE_DOMAIN/api/2025-01/graphql.json with X-Shopify-Storefront-Access-Token; Admin: X-Shopify-Access-Token on /admin/api/2025-01/graphql.json."],
    ["woocommerce", "WooCommerce", "#7f54b3", "https://woocommerce.com", "https://woocommerce.github.io/woocommerce-rest-api-docs/", "client", "WOOCOMMERCE_URL,WOOCOMMERCE_KEY,WOOCOMMERCE_SECRET", "WordPress shops.", "fetch(`${env.WOOCOMMERCE_URL}/wp-json/wc/v3/products`) with Basic KEY:SECRET."],
    ["bigcommerce", "BigCommerce", "#121118", "https://www.bigcommerce.com", "https://developer.bigcommerce.com/docs/rest-management", "token", "BIGCOMMERCE_STORE_HASH,BIGCOMMERCE_ACCESS_TOKEN", "Online store platform.", "https://api.bigcommerce.com/stores/STORE_HASH/v3/catalog/products with header X-Auth-Token."],
    ["gumroad", "Gumroad", "#ff90e8", "https://gumroad.com", "https://app.gumroad.com/api", "token", "GUMROAD_ACCESS_TOKEN", "Sell digital products simply.", "https://api.gumroad.com/v2/products?access_token=env.GUMROAD_ACCESS_TOKEN; license check: POST /v2/licenses/verify."],
    ["ecwid", "Ecwid", "#0087cd", "https://www.ecwid.com", "https://api-docs.ecwid.com/reference/overview", "token", "ECWID_STORE_ID,ECWID_SECRET_TOKEN", "Store you add to any site.", `${bearer("https://app.ecwid.com/api/v3/STORE_ID/products", "ECWID_SECRET_TOKEN")}.`],
    ["printful", "Printful", "#000000", "https://www.printful.com", "https://developers.printful.com/docs/", "token", "PRINTFUL_API_TOKEN", "Print on demand and dropshipping.", `${bearer("https://api.printful.com/orders", "PRINTFUL_API_TOKEN")}.`],
    ["printify", "Printify", "#39b75d", "https://printify.com", "https://developers.printify.com/", "token", "PRINTIFY_API_TOKEN,PRINTIFY_SHOP_ID?", "Print on demand.", `${bearer("https://api.printify.com/v1/shops.json", "PRINTIFY_API_TOKEN")}.`],
    ["shippo", "Shippo", "#1f2937", "https://goshippo.com", "https://docs.goshippo.com/shippoapi/public-api/", "token", "SHIPPO_API_TOKEN", "Shipping labels and rates.", "POST https://api.goshippo.com/shipments/ with header authorization: ShippoToken env.SHIPPO_API_TOKEN."],
    ["easypost", "EasyPost", "#1d4ed8", "https://www.easypost.com", "https://docs.easypost.com/docs", "key", "EASYPOST_API_KEY", "Shipping with many carriers.", "POST https://api.easypost.com/v2/shipments with Basic API_KEY: (empty password)."],
    ["sendcloud", "Sendcloud", "#1b4fa0", "https://www.sendcloud.com", "https://api.sendcloud.dev/docs/sendcloud-public-api/", "client", "SENDCLOUD_PUBLIC_KEY,SENDCLOUD_SECRET_KEY", "Shipping for European shops.", "https://panel.sendcloud.sc/api/v2/parcels with Basic PUBLIC_KEY:SECRET_KEY."],
    ["snipcart", "Snipcart", "#2e3a59", "https://snipcart.com", "https://docs.snipcart.com/v3/api-reference/introduction", "key", "SNIPCART_SECRET_KEY", "Cart you add to any site.", "https://app.snipcart.com/api/orders with Basic SECRET_KEY: and accept: application/json."],
    ["etsy", "Etsy", "#f1641e", "https://www.etsy.com", "https://developers.etsy.com/documentation/", "key", "ETSY_API_KEY,ETSY_SHARED_SECRET?", "Your Etsy shop's listings.", "https://openapi.etsy.com/v3/application/shops/SHOP_ID/listings/active with header x-api-key: env.ETSY_API_KEY."],
    ["medusa", "Medusa", "#000000", "https://medusajs.com", "https://docs.medusajs.com/api/store", "key", "MEDUSA_BACKEND_URL,MEDUSA_PUBLISHABLE_KEY,MEDUSA_ADMIN_TOKEN?", "Open-source commerce backend.", "fetch(`${env.MEDUSA_BACKEND_URL}/store/products`, { headers: { 'x-publishable-api-key': env.MEDUSA_PUBLISHABLE_KEY } })."],
    ["swell", "Swell", "#000000", "https://www.swell.is", "https://developers.swell.is/backend-api", "key", "SWELL_STORE_ID,SWELL_SECRET_KEY", "Headless commerce.", "https://api.swell.store/products with Basic STORE_ID:SECRET_KEY."],
  ]),
  ...make("work", [
    ["notion", "Notion", "#000000", "https://www.notion.so", "https://developers.notion.com/reference/intro", "token", "NOTION_TOKEN,NOTION_DATABASE_ID?", "Pages and databases as your app's content.", "POST https://api.notion.com/v1/databases/DATABASE_ID/query with Bearer env.NOTION_TOKEN and Notion-Version: 2022-06-28 (share the page with the integration)."],
    ["airtable", "Airtable", "#18bfff", "https://airtable.com", "https://airtable.com/developers/web/api/introduction", "token", "AIRTABLE_TOKEN,AIRTABLE_BASE_ID", "Spreadsheet-database for your data.", `${bearer("https://api.airtable.com/v0/BASE_ID/TABLE", "AIRTABLE_TOKEN")} (a personal access token).`],
    ["google-sheets", "Google Sheets", "#0f9d58", "https://workspace.google.com/products/sheets/", "https://developers.google.com/sheets/api/reference/rest", "key", "GOOGLE_SERVICE_ACCOUNT,GOOGLE_SHEET_ID", "Read and write a spreadsheet.", "Sign a JWT with the service account JSON (RS256, crypto.subtle), exchange it at https://oauth2.googleapis.com/token, then https://sheets.googleapis.com/v4/spreadsheets/SHEET_ID/values/A1:append (share the sheet with the service account's email)."],
    ["google-calendar", "Google Calendar", "#4285f4", "https://calendar.google.com", "https://developers.google.com/calendar/api/v3/reference", "key", "GOOGLE_SERVICE_ACCOUNT,GOOGLE_CALENDAR_ID", "Read and add calendar events.", "Service account token as for Sheets, then https://www.googleapis.com/calendar/v3/calendars/CALENDAR_ID/events (share the calendar with the service account)."],
    ["calendly", "Calendly", "#006bff", "https://calendly.com", "https://developer.calendly.com/api-docs", "token", "CALENDLY_TOKEN", "Booking links and scheduled events.", `${bearer("https://api.calendly.com/scheduled_events", "CALENDLY_TOKEN")}.`],
    ["cal-com", "Cal.com", "#111827", "https://cal.com", "https://cal.com/docs/api-reference/v2/introduction", "key", "CALCOM_API_KEY", "Open-source scheduling.", `${bearer("https://api.cal.com/v2/bookings", "CALCOM_API_KEY")} with cal-api-version header.`],
    ["trello", "Trello", "#0052cc", "https://trello.com", "https://developer.atlassian.com/cloud/trello/rest/", "key", "TRELLO_API_KEY,TRELLO_TOKEN", "Boards, lists and cards.", "POST https://api.trello.com/1/cards?idList=..&key=env.TRELLO_API_KEY&token=env.TRELLO_TOKEN."],
    ["asana", "Asana", "#f06a6a", "https://asana.com", "https://developers.asana.com/reference/rest-api-reference", "token", "ASANA_TOKEN", "Tasks and projects.", `${bearer("https://app.asana.com/api/1.0/tasks", "ASANA_TOKEN")}.`],
    ["linear", "Linear", "#5e6ad2", "https://linear.app", "https://developers.linear.app/docs/graphql/working-with-the-graphql-api", "key", "LINEAR_API_KEY", "Issues for product teams.", "POST https://api.linear.app/graphql with header authorization: env.LINEAR_API_KEY and {query}."],
    ["jira", "Jira", "#0052cc", "https://www.atlassian.com/software/jira", "https://developer.atlassian.com/cloud/jira/platform/rest/v3/", "token", "JIRA_SITE,JIRA_EMAIL,JIRA_API_TOKEN", "Issues and projects by Atlassian.", "POST https://SITE.atlassian.net/rest/api/3/issue with Basic EMAIL:API_TOKEN."],
    ["clickup", "ClickUp", "#7b68ee", "https://clickup.com", "https://developer.clickup.com/reference", "token", "CLICKUP_TOKEN", "Tasks, docs and goals.", "POST https://api.clickup.com/api/v2/list/LIST_ID/task with header authorization: env.CLICKUP_TOKEN."],
    ["monday", "monday.com", "#ff3d57", "https://monday.com", "https://developer.monday.com/api-reference/", "token", "MONDAY_TOKEN", "Work boards.", "POST https://api.monday.com/v2 with header authorization: env.MONDAY_TOKEN and {query}."],
    ["todoist", "Todoist", "#e44332", "https://todoist.com", "https://developer.todoist.com/rest/v2/", "token", "TODOIST_TOKEN", "To-do lists.", `${bearer("https://api.todoist.com/rest/v2/tasks", "TODOIST_TOKEN")}.`],
    ["typeform", "Typeform", "#262627", "https://www.typeform.com", "https://www.typeform.com/developers/", "token", "TYPEFORM_TOKEN,TYPEFORM_WEBHOOK_SECRET?", "Forms and surveys.", `${bearer("https://api.typeform.com/forms/FORM_ID/responses", "TYPEFORM_TOKEN")}; webhooks signed (Typeform-Signature).`],
    ["tally", "Tally", "#000000", "https://tally.so", "https://developers.tally.so/", "key", "TALLY_API_KEY,TALLY_SIGNING_SECRET?", "Free forms.", `${bearer("https://api.tally.so/forms", "TALLY_API_KEY")}; webhooks carry Tally-Signature.`],
    ["zapier-webhook", "Zapier (webhook)", "#ff4f00", "https://zapier.com", "https://help.zapier.com/hc/en-us/articles/8496288690317", "webhook", "ZAPIER_WEBHOOK_URL", "Start a Zap from your app.", hook("ZAPIER_WEBHOOK_URL", "the event")],
    ["make-webhook", "Make (webhook)", "#6d00cc", "https://www.make.com", "https://www.make.com/en/help/tools/webhooks", "webhook", "MAKE_WEBHOOK_URL", "Start a Make scenario from your app.", hook("MAKE_WEBHOOK_URL", "the event")],
    ["n8n-webhook", "n8n (webhook)", "#ea4b71", "https://n8n.io", "https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/", "webhook", "N8N_WEBHOOK_URL,N8N_WEBHOOK_TOKEN?", "Start an n8n workflow from your app.", hook("N8N_WEBHOOK_URL", "the event") + " Send env.N8N_WEBHOOK_TOKEN as a header if the workflow checks one."],
  ]),
  ...make("social", [
    ["x", "X (Twitter)", "#000000", "https://x.com", "https://docs.x.com/x-api/introduction", "token", "X_BEARER_TOKEN,X_API_KEY?,X_API_SECRET?,X_ACCESS_TOKEN?,X_ACCESS_SECRET?", "Read and publish posts on X.", `${bearer("https://api.x.com/2/tweets/search/recent?query=...", "X_BEARER_TOKEN")}; posting needs the user-context keys (OAuth 1.0a signature).`],
    ["meta-graph", "Facebook (Meta Graph)", "#0866ff", "https://developers.facebook.com", "https://developers.facebook.com/docs/graph-api/", "token", "META_PAGE_TOKEN,META_PAGE_ID", "Facebook Pages: posts and messages.", "https://graph.facebook.com/v21.0/PAGE_ID/posts?access_token=env.META_PAGE_TOKEN."],
    ["instagram", "Instagram", "#e4405f", "https://www.instagram.com", "https://developers.facebook.com/docs/instagram-platform", "token", "INSTAGRAM_TOKEN,INSTAGRAM_USER_ID", "Show your posts and publish media.", "https://graph.instagram.com/v21.0/me/media?fields=id,caption,media_url,permalink&access_token=env.INSTAGRAM_TOKEN."],
    ["linkedin", "LinkedIn", "#0a66c2", "https://www.linkedin.com", "https://learn.microsoft.com/linkedin/", "token", "LINKEDIN_ACCESS_TOKEN", "Share posts on LinkedIn.", `${bearer("https://api.linkedin.com/rest/posts", "LINKEDIN_ACCESS_TOKEN")} with LinkedIn-Version header (POST).`],
    ["youtube", "YouTube Data", "#ff0000", "https://www.youtube.com", "https://developers.google.com/youtube/v3/docs", "key", "YOUTUBE_API_KEY", "Videos, channels and playlists.", "https://www.googleapis.com/youtube/v3/search?part=snippet&q=...&key=env.YOUTUBE_API_KEY."],
    ["tiktok", "TikTok", "#000000", "https://www.tiktok.com", "https://developers.tiktok.com/doc/overview", "client", "TIKTOK_CLIENT_KEY,TIKTOK_CLIENT_SECRET", "Embed and publish TikTok videos.", "Get a token at https://open.tiktokapis.com/v2/oauth/token/, then call https://open.tiktokapis.com/v2/... with Bearer."],
    ["pinterest", "Pinterest", "#e60023", "https://www.pinterest.com", "https://developers.pinterest.com/docs/api/v5/", "token", "PINTEREST_ACCESS_TOKEN", "Pins and boards.", `${bearer("https://api.pinterest.com/v5/pins", "PINTEREST_ACCESS_TOKEN")}.`],
    ["reddit", "Reddit", "#ff4500", "https://www.reddit.com", "https://www.reddit.com/dev/api/", "client", "REDDIT_CLIENT_ID,REDDIT_CLIENT_SECRET", "Posts and comments from Reddit.", "POST https://www.reddit.com/api/v1/access_token (client_credentials, Basic), then https://oauth.reddit.com/r/NAME/hot with a User-Agent."],
    ["bluesky", "Bluesky", "#0085ff", "https://bsky.app", "https://docs.bsky.app/", "token", "BLUESKY_HANDLE,BLUESKY_APP_PASSWORD", "Post on Bluesky.", "POST https://bsky.social/xrpc/com.atproto.server.createSession {identifier, password: app password}, then com.atproto.repo.createRecord."],
    ["mastodon", "Mastodon", "#6364ff", "https://joinmastodon.org", "https://docs.joinmastodon.org/api/", "token", "MASTODON_URL,MASTODON_ACCESS_TOKEN", "Post on a Mastodon server.", "POST `${env.MASTODON_URL}/api/v1/statuses` with Bearer env.MASTODON_ACCESS_TOKEN and {status}."],
    ["twitch", "Twitch", "#9146ff", "https://www.twitch.tv", "https://dev.twitch.tv/docs/api/", "client", "TWITCH_CLIENT_ID,TWITCH_CLIENT_SECRET", "Streams, channels and clips.", "POST https://id.twitch.tv/oauth2/token (client_credentials), then https://api.twitch.tv/helix/streams with Client-Id and Bearer."],
    ["spotify", "Spotify", "#1db954", "https://www.spotify.com", "https://developer.spotify.com/documentation/web-api", "client", "SPOTIFY_CLIENT_ID,SPOTIFY_CLIENT_SECRET", "Music catalogue, playlists and players.", "POST https://accounts.spotify.com/api/token (client_credentials, Basic), then https://api.spotify.com/v1/search?q=...&type=track."],
  ]),
  ...make("media", [
    ["cloudinary", "Cloudinary", "#3448c5", "https://cloudinary.com", "https://cloudinary.com/documentation/image_upload_api_reference", "key", "CLOUDINARY_CLOUD_NAME+,CLOUDINARY_API_KEY,CLOUDINARY_API_SECRET", "Image and video upload, resize and delivery.", "Signed upload: POST https://api.cloudinary.com/v1_1/CLOUD_NAME/image/upload with api_key, timestamp and signature = SHA-1 of the sorted params + API_SECRET."],
    ["imagekit", "ImageKit", "#0450d5", "https://imagekit.io", "https://imagekit.io/docs/api-reference", "key", "IMAGEKIT_PRIVATE_KEY,IMAGEKIT_URL_ENDPOINT+", "Image CDN and transformations.", "POST https://upload.imagekit.io/api/v1/files/upload with Basic PRIVATE_KEY: ."],
    ["uploadcare", "Uploadcare", "#3771ff", "https://uploadcare.com", "https://uploadcare.com/api-refs/", "key", "UPLOADCARE_PUBLIC_KEY+,UPLOADCARE_SECRET_KEY", "File uploads and image CDN.", "REST https://api.uploadcare.com/files/ with header authorization: Uploadcare.Simple PUBLIC_KEY:SECRET_KEY."],
    ["mux", "Mux", "#fa50b5", "https://www.mux.com", "https://docs.mux.com/api-reference", "token", "MUX_TOKEN_ID,MUX_TOKEN_SECRET", "Video hosting and streaming.", "POST https://api.mux.com/video/v1/uploads with Basic TOKEN_ID:TOKEN_SECRET (direct uploads from the browser)."],
    ["vimeo", "Vimeo", "#1ab7ea", "https://vimeo.com", "https://developer.vimeo.com/api/reference", "token", "VIMEO_ACCESS_TOKEN", "Video hosting and players.", `${bearer("https://api.vimeo.com/me/videos", "VIMEO_ACCESS_TOKEN")}.`],
    ["unsplash", "Unsplash", "#000000", "https://unsplash.com", "https://unsplash.com/documentation", "key", "UNSPLASH_ACCESS_KEY", "Free high-quality photos.", "https://api.unsplash.com/search/photos?query=... with header authorization: Client-ID env.UNSPLASH_ACCESS_KEY (credit the photographer)."],
    ["pexels", "Pexels", "#05a081", "https://www.pexels.com", "https://www.pexels.com/api/documentation/", "key", "PEXELS_API_KEY", "Free photos and videos.", "https://api.pexels.com/v1/search?query=... with header authorization: env.PEXELS_API_KEY."],
    ["giphy", "GIPHY", "#000000", "https://giphy.com", "https://developers.giphy.com/docs/api/", "key", "GIPHY_API_KEY", "GIFs and stickers.", "https://api.giphy.com/v1/gifs/search?api_key=env.GIPHY_API_KEY&q=...."],
    ["cloudflare-stream", "Cloudflare Stream", "#f38020", "https://www.cloudflare.com/products/cloudflare-stream/", "https://developers.cloudflare.com/stream/", "token", "CF_STREAM_ACCOUNT_ID,CF_STREAM_API_TOKEN", "Video upload, encoding and playback.", "POST https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/stream/direct_upload with Bearer env.CF_STREAM_API_TOKEN."],
    ["cloudflare-images", "Cloudflare Images", "#f38020", "https://www.cloudflare.com/developer-platform/products/cloudflare-images/", "https://developers.cloudflare.com/images/", "token", "CF_IMAGES_ACCOUNT_ID,CF_IMAGES_API_TOKEN", "Image storage and resizing.", "POST https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/images/v1 with Bearer env.CF_IMAGES_API_TOKEN."],
    ["bunny", "Bunny.net", "#ff7854", "https://bunny.net", "https://docs.bunny.net/reference/bunnynet-api-overview", "key", "BUNNY_STORAGE_ZONE,BUNNY_STORAGE_KEY,BUNNY_STREAM_KEY?", "CDN, storage and video.", "PUT https://storage.bunnycdn.com/ZONE/path/file with header AccessKey: env.BUNNY_STORAGE_KEY."],
    ["tmdb", "TMDB", "#01b4e4", "https://www.themoviedb.org", "https://developer.themoviedb.org/reference/intro/getting-started", "token", "TMDB_READ_TOKEN", "Movies and TV shows data.", `${bearer("https://api.themoviedb.org/3/search/movie?query=...", "TMDB_READ_TOKEN")}.`],
  ]),
  ...make("analytics", [
    ["google-analytics", "Google Analytics", "#e37400", "https://analytics.google.com", "https://developers.google.com/analytics/devguides/collection/protocol/ga4", "key", "GA_MEASUREMENT_ID+,GA_API_SECRET", "Visits and events (GA4).", "Server events: POST https://www.google-analytics.com/mp/collect?measurement_id=ID&api_secret=SECRET with {client_id, events}. BitPull's own visit statistics are included."],
    ["plausible", "Plausible", "#5850ec", "https://plausible.io", "https://plausible.io/docs/events-api", "key", "PLAUSIBLE_DOMAIN+,PLAUSIBLE_API_KEY?", "Privacy-friendly web analytics.", "POST https://plausible.io/api/event with {name, url, domain} and the visitor's User-Agent and X-Forwarded-For."],
    ["posthog", "PostHog", "#f54e00", "https://posthog.com", "https://posthog.com/docs/api", "key", "POSTHOG_API_KEY,POSTHOG_HOST?", "Product analytics, feature flags and replays.", "POST `${env.POSTHOG_HOST || 'https://us.i.posthog.com'}/capture/` with {api_key, event, distinct_id, properties}."],
    ["mixpanel", "Mixpanel", "#7856ff", "https://mixpanel.com", "https://developer.mixpanel.com/reference/overview", "token", "MIXPANEL_TOKEN+", "Product analytics.", "POST https://api.mixpanel.com/track with [{event, properties: {token: env.MIXPANEL_TOKEN, distinct_id}}]."],
    ["amplitude", "Amplitude", "#1e61f0", "https://amplitude.com", "https://amplitude.com/docs/apis/analytics/http-v2", "key", "AMPLITUDE_API_KEY", "Product analytics.", "POST https://api2.amplitude.com/2/httpapi with {api_key, events}."],
    ["segment", "Segment", "#52bd94", "https://segment.com", "https://segment.com/docs/connections/sources/catalog/libraries/server/http-api/", "key", "SEGMENT_WRITE_KEY", "Collect events and send them to other tools.", "POST https://api.segment.io/v1/track with Basic WRITE_KEY: and {userId, event, properties}."],
    ["sentry", "Sentry", "#362d59", "https://sentry.io", "https://docs.sentry.io/api/", "key", "SENTRY_DSN+", "Error tracking.", "Send errors to the DSN's envelope endpoint (https://HOST/api/PROJECT/envelope/) with X-Sentry-Auth built from the DSN's key."],
    ["better-stack", "Better Stack", "#000000", "https://betterstack.com", "https://betterstack.com/docs/logs/", "token", "BETTERSTACK_SOURCE_TOKEN,BETTERSTACK_INGEST_URL?", "Logs and uptime monitoring.", "POST JSON logs to env.BETTERSTACK_INGEST_URL (or https://in.logs.betterstack.com) with Bearer env.BETTERSTACK_SOURCE_TOKEN."],
    ["umami", "Umami", "#000000", "https://umami.is", "https://umami.is/docs/api", "key", "UMAMI_URL,UMAMI_WEBSITE_ID", "Simple, private analytics.", "POST `${env.UMAMI_URL}/api/send` with {type:'event', payload:{website: env.UMAMI_WEBSITE_ID, url, name}} and the visitor's User-Agent."],
    ["fathom", "Fathom Analytics", "#8c63e9", "https://usefathom.com", "https://usefathom.com/api", "token", "FATHOM_API_TOKEN,FATHOM_SITE_ID", "Privacy-first analytics.", `${bearer("https://api.usefathom.com/v1/aggregations", "FATHOM_API_TOKEN")}.`],
  ]),
  ...make("dev", [
    ["github", "GitHub", "#181717", "https://github.com", "https://docs.github.com/rest", "token", "GITHUB_TOKEN", "Repositories, issues and releases.", `${bearer("https://api.github.com/repos/OWNER/REPO/issues", "GITHUB_TOKEN")} with a User-Agent header (a fine-grained token).`],
    ["gitlab", "GitLab", "#fc6d26", "https://gitlab.com", "https://docs.gitlab.com/api/rest/", "token", "GITLAB_TOKEN,GITLAB_URL?", "Repositories, issues and pipelines.", "fetch https://gitlab.com/api/v4/projects/ID/issues with header PRIVATE-TOKEN: env.GITLAB_TOKEN."],
    ["vercel", "Vercel", "#000000", "https://vercel.com", "https://vercel.com/docs/rest-api", "token", "VERCEL_TOKEN", "Deployments and projects on Vercel.", `${bearer("https://api.vercel.com/v6/deployments", "VERCEL_TOKEN")}.`],
    ["netlify", "Netlify", "#00c7b7", "https://www.netlify.com", "https://docs.netlify.com/api/get-started/", "token", "NETLIFY_TOKEN", "Sites and builds on Netlify.", `${bearer("https://api.netlify.com/api/v1/sites", "NETLIFY_TOKEN")}.`],
    ["cloudflare-api", "Cloudflare API", "#f38020", "https://www.cloudflare.com", "https://developers.cloudflare.com/api/", "token", "CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID?", "Your own Cloudflare account: DNS, Workers AI and more.", `${bearer("https://api.cloudflare.com/client/v4/accounts/ID/ai/run/MODEL", "CLOUDFLARE_API_TOKEN")}.`],
    ["algolia", "Algolia", "#003dff", "https://www.algolia.com", "https://www.algolia.com/doc/rest-api/search/", "key", "ALGOLIA_APP_ID+,ALGOLIA_ADMIN_KEY,ALGOLIA_SEARCH_KEY?+", "Fast search for your content.", "POST https://APP_ID-dsn.algolia.net/1/indexes/INDEX/query with headers X-Algolia-Application-Id and X-Algolia-API-Key (admin key only on the server)."],
    ["meilisearch", "Meilisearch", "#ff5caa", "https://www.meilisearch.com", "https://www.meilisearch.com/docs/reference/api/overview", "key", "MEILISEARCH_URL,MEILISEARCH_KEY", "Open-source search engine.", "POST `${env.MEILISEARCH_URL}/indexes/NAME/search` with Bearer env.MEILISEARCH_KEY and {q}."],
    ["typesense", "Typesense", "#d90368", "https://typesense.org", "https://typesense.org/docs/latest/api/", "key", "TYPESENSE_URL,TYPESENSE_API_KEY", "Open-source typo-tolerant search.", "fetch(`${env.TYPESENSE_URL}/collections/NAME/documents/search?q=...&query_by=title`, { headers: { 'X-TYPESENSE-API-KEY': env.TYPESENSE_API_KEY } })."],
    ["browserless", "Browserless", "#ff6550", "https://www.browserless.io", "https://docs.browserless.io/", "token", "BROWSERLESS_TOKEN", "Headless browsers: screenshots, PDFs, scraping.", "POST https://production-sfo.browserless.io/pdf?token=env.BROWSERLESS_TOKEN with {url}."],
    ["scrapingbee", "ScrapingBee", "#ffc800", "https://www.scrapingbee.com", "https://www.scrapingbee.com/documentation/", "key", "SCRAPINGBEE_API_KEY", "Web scraping with proxies.", "https://app.scrapingbee.com/api/v1/?api_key=env.SCRAPINGBEE_API_KEY&url=ENCODED_URL."],
    ["firecrawl", "Firecrawl", "#ff4c00", "https://www.firecrawl.dev", "https://docs.firecrawl.dev/api-reference/introduction", "key", "FIRECRAWL_API_KEY", "Turn websites into clean text for AI.", `${bearer("https://api.firecrawl.dev/v1/scrape", "FIRECRAWL_API_KEY")} (POST {url, formats:['markdown']}).`],
    ["apify", "Apify", "#00c47c", "https://apify.com", "https://docs.apify.com/api/v2", "token", "APIFY_TOKEN", "Ready-made scrapers and automations.", `${bearer("https://api.apify.com/v2/acts/ACTOR/run-sync-get-dataset-items", "APIFY_TOKEN")} (POST the input).`],
    ["serpapi", "SerpApi", "#2f2f2f", "https://serpapi.com", "https://serpapi.com/search-api", "key", "SERPAPI_KEY", "Search engine results as JSON.", "https://serpapi.com/search.json?q=...&api_key=env.SERPAPI_KEY."],
    ["exa", "Exa", "#1f40ed", "https://exa.ai", "https://docs.exa.ai/reference/search", "key", "EXA_API_KEY", "Web search built for AI.", "POST https://api.exa.ai/search with header x-api-key: env.EXA_API_KEY and {query}."],
    ["tavily", "Tavily", "#3f51b5", "https://tavily.com", "https://docs.tavily.com/documentation/api-reference/endpoint/search", "key", "TAVILY_API_KEY", "Search API for AI agents.", `${bearer("https://api.tavily.com/search", "TAVILY_API_KEY")} (POST {query}).`],
    ["turnstile", "Cloudflare Turnstile", "#f38020", "https://www.cloudflare.com/products/turnstile/", "https://developers.cloudflare.com/turnstile/", "key", "TURNSTILE_SECRET_KEY,TURNSTILE_SITE_KEY?+", "Free, private anti-bot check for forms.", "POST https://challenges.cloudflare.com/turnstile/v0/siteverify with {secret: env.TURNSTILE_SECRET_KEY, response, remoteip}; the site key goes in the page."],
    ["hcaptcha", "hCaptcha", "#0074bf", "https://www.hcaptcha.com", "https://docs.hcaptcha.com/", "key", "HCAPTCHA_SECRET,HCAPTCHA_SITE_KEY?+", "Anti-bot check for forms.", "POST form data https://api.hcaptcha.com/siteverify with secret and response."],
    ["recaptcha", "Google reCAPTCHA", "#4a90e2", "https://www.google.com/recaptcha/about/", "https://developers.google.com/recaptcha/docs/verify", "key", "RECAPTCHA_SECRET_KEY,RECAPTCHA_SITE_KEY?+", "Google's anti-bot check.", "POST https://www.google.com/recaptcha/api/siteverify with secret and response."],
  ]),
  ...make("other", [
    // The app's own sign-in, with its brand and no BitPull page in between (2026-12-11): server/bitpull.js uses them by itself.
    ["google-login", "Sign in with Google (your own app)", "#4285f4", "https://console.cloud.google.com/apis/credentials", "https://developers.google.com/identity/protocols/oauth2/web-server", "client", "GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET", "Your own Google OAuth client: your app's name, no BitPull page.", "Nothing to write: server/bitpull.js sends /auth/google to Google with these and handles /auth/google/callback. In Google Cloud the authorized redirect URI is https://<the app's address>/auth/google/callback."],
    ["github-login", "Sign in with GitHub (your own app)", "#24292f", "https://github.com/settings/developers", "https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps", "client", "GITHUB_CLIENT_ID,GITHUB_CLIENT_SECRET", "Your own GitHub OAuth app: your app's name, no BitPull page.", "Nothing to write: server/bitpull.js sends /auth/github to GitHub with these and handles /auth/github/callback. The OAuth app's callback URL is https://<the app's address>/auth/github/callback."],
    ["deepl", "DeepL", "#0f2b46", "https://www.deepl.com", "https://developers.deepl.com/docs", "key", "DEEPL_API_KEY", "High-quality translation.", "POST https://api-free.deepl.com/v2/translate (api.deepl.com for Pro) with header authorization: DeepL-Auth-Key env.DEEPL_API_KEY and {text:[...], target_lang}."],
    ["google-translate", "Google Translate", "#4285f4", "https://cloud.google.com/translate", "https://cloud.google.com/translate/docs/reference/rest", "key", "GOOGLE_TRANSLATE_API_KEY", "Translation in over 100 languages.", "POST https://translation.googleapis.com/language/translate/v2?key=env.GOOGLE_TRANSLATE_API_KEY with {q, target}."],
    ["exchangerate-api", "ExchangeRate-API", "#2b6cb0", "https://www.exchangerate-api.com", "https://www.exchangerate-api.com/docs/overview", "key", "EXCHANGERATE_API_KEY", "Currency exchange rates.", "https://v6.exchangerate-api.com/v6/KEY/latest/EUR."],
    ["alpha-vantage", "Alpha Vantage", "#5a3fc0", "https://www.alphavantage.co", "https://www.alphavantage.co/documentation/", "key", "ALPHAVANTAGE_API_KEY", "Stock, forex and crypto prices.", "https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=IBM&apikey=env.ALPHAVANTAGE_API_KEY."],
    ["coingecko", "CoinGecko", "#8dc63f", "https://www.coingecko.com", "https://docs.coingecko.com/reference/introduction", "key", "COINGECKO_API_KEY", "Crypto prices and market data.", "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=eur with header x-cg-demo-api-key: env.COINGECKO_API_KEY."],
    ["finnhub", "Finnhub", "#1db954", "https://finnhub.io", "https://finnhub.io/docs/api", "key", "FINNHUB_API_KEY", "Real-time stock data and news.", "https://finnhub.io/api/v1/quote?symbol=AAPL&token=env.FINNHUB_API_KEY."],
    ["newsapi", "NewsAPI", "#000000", "https://newsapi.org", "https://newsapi.org/docs", "key", "NEWSAPI_KEY", "News headlines from many sources.", "https://newsapi.org/v2/top-headlines?country=it with header X-Api-Key: env.NEWSAPI_KEY."],
    ["hunter", "Hunter", "#fa5320", "https://hunter.io", "https://hunter.io/api-documentation", "key", "HUNTER_API_KEY", "Find and verify email addresses.", "https://api.hunter.io/v2/email-verifier?email=...&api_key=env.HUNTER_API_KEY."],
    ["zerobounce", "ZeroBounce", "#0e76bc", "https://www.zerobounce.net", "https://www.zerobounce.net/docs/", "key", "ZEROBOUNCE_API_KEY", "Email address validation.", "https://api.zerobounce.net/v2/validate?api_key=env.ZEROBOUNCE_API_KEY&email=...."],
    ["lob", "Lob", "#0099d7", "https://www.lob.com", "https://docs.lob.com/", "key", "LOB_API_KEY", "Send letters and postcards by post.", "POST https://api.lob.com/v1/postcards with Basic API_KEY: ."],
    ["docusign", "Docusign", "#4c00ff", "https://www.docusign.com", "https://developers.docusign.com/docs/esign-rest-api/", "client", "DOCUSIGN_INTEGRATION_KEY,DOCUSIGN_USER_ID,DOCUSIGN_ACCOUNT_ID,DOCUSIGN_PRIVATE_KEY", "Electronic signatures.", "JWT grant: sign with the RSA private key (crypto.subtle), exchange at https://account-d.docusign.com/oauth/token, then POST envelopes to the eSignature REST API."],
    ["pdfmonkey", "PDFMonkey", "#2c3e50", "https://www.pdfmonkey.io", "https://docs.pdfmonkey.io/", "key", "PDFMONKEY_API_KEY", "PDFs from templates.", `${bearer("https://api.pdfmonkey.io/api/v1/documents", "PDFMONKEY_API_KEY")} (POST document_template_id, payload).`],
  ]),
];

export const appConnector = (id: string) => APP_CONNECTORS.find((c) => c.id === id);

/** A custom connector's id: "custom-" and a short slug of its name. */
export const customConnectorId = (name: string) =>
  `custom-${
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "api"
  }`;
export const isCustomConnectorId = (id: string) => /^custom-[a-z0-9-]{1,40}$/.test(id);

export class AppConnectorError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code);
  }
}

/**
 * The names and values a person gives for one connector, checked: names from the catalogue (or any valid name for a
 * custom one), never BitPull's own, values not empty and within Cloudflare's size. Never echoes a value in an error.
 */
export function checkConnectorSecrets(connectorId: string, secrets: Record<string, unknown>): Record<string, string> {
  const entries = Object.entries(secrets ?? {});
  if (!entries.length) throw new AppConnectorError("connector_no_secrets");
  if (entries.length > APP_CONNECTOR_LIMITS.secretsPerConnector) throw new AppConnectorError("connector_too_many_secrets");
  const known = appConnector(connectorId);
  if (!known && !isCustomConnectorId(connectorId)) throw new AppConnectorError("connector_not_found", 404);
  const allowed = known ? new Set(known.secrets.map((s) => s.name)) : null;
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!APP_SECRET_NAME.test(name) || reservedSecretName(name)) throw new AppConnectorError("connector_bad_name");
    if (allowed && !allowed.has(name)) throw new AppConnectorError("connector_bad_name");
    if (typeof value !== "string" || !value.trim()) throw new AppConnectorError("connector_empty_value");
    if (new TextEncoder().encode(value).length > APP_CONNECTOR_LIMITS.valueBytes) throw new AppConnectorError("connector_value_too_large");
    out[name] = value.trim();
  }
  return out;
}

/** The catalogue as the page needs it (no hints: those are for the builder AI). */
export const appConnectorsPublic = () => ({
  categories: APP_CONNECTOR_CATEGORIES,
  connectors: APP_CONNECTORS.map(({ hint: _h, ...c }) => c),
  limits: APP_CONNECTOR_LIMITS,
});

/** The names of a connector's keys that are made to be seen in web pages. */
export const publicSecretNames = (id: string) => new Set((appConnector(id)?.secrets ?? []).filter((s) => s.public).map((s) => s.name));

export interface PromptConnector {
  id: string;
  name: string;
  /** Names of the keys attached to the project (never values). */
  secrets: string[];
  /** Values of the PUBLIC keys only (publishable keys, site keys…), for the front-end code. */
  publicValues?: Record<string, string>;
}

/**
 * What the builder AI is told about outside services: the names of the env variables attached to the project (never
 * a secret value), the values of public keys only, the services in the person's account it may attach with
 * [[connect:ID]], and how to call each service. `kind` "site": a page with no server (public keys only).
 */
export function appConnectorsPrompt(connected: PromptConnector[], opts: { kind?: "site" | "app"; account?: { id: string; name: string }[] } = {}): string[] {
  const app = (opts.kind ?? "app") === "app";
  const lines = [
    "",
    "OUTSIDE SERVICES (Connectors)",
    "- The person connects outside services (payments, email, AI, maps…) ONCE in their account; BitPull keeps the keys and attaches them to projects. Never ask the person to paste a key in the chat, never print or log a key.",
    app
      ? "- Secret keys are used ONLY in server/index.js as env.NAME, through fetch to the service's REST API (no npm packages on the server). Never put a secret key in pages."
      : "- This is a site without a server: only PUBLIC keys (listed with their value below) may be used, in the pages. If the work needs a secret key, BitPull turns the site into an app when you ask for the service.",
    "- PUBLIC keys (publishable keys, site keys, measurement ids) are made for web pages: write their value directly in the front-end code where the service's browser library needs it.",
    "- When the work needs a service, write on its own line in your message: [[connect:ID]] (e.g. [[connect:stripe]], [[connect:resend]], [[connect:google-maps]], [[connect:supabase]], [[connect:openai]]). BitPull attaches it to this project if the person has it, or asks them to connect it; build the code with the service's usual env names meanwhile.",
  ];
  if (connected.length) {
    lines.push("- Attached to this project:");
    for (const c of connected.slice(0, 40)) {
      const known = appConnector(c.id);
      const pub = Object.entries(c.publicValues ?? {}).filter(([n]) => publicSecretNames(c.id).has(n));
      const secret = c.secrets.filter((s) => !pub.some(([n]) => n === s));
      const parts = [
        app && secret.length ? secret.map((s) => `env.${s}`).join(", ") : "",
        pub.length ? `PUBLIC: ${pub.map(([n, v]) => `${n} = ${JSON.stringify(v.slice(0, 400))}`).join(", ")}` : "",
      ].filter(Boolean);
      lines.push(`  - ${known?.name ?? c.name} (${c.id}): ${parts.join("; ") || "attached"}${known && app ? `. ${known.hint}` : ""}`);
    }
  }
  const more = (opts.account ?? []).filter((a) => !connected.some((c) => c.id === a.id)).slice(0, 40);
  if (more.length) lines.push(`- Connected in the person's account, not yet in this project (write [[connect:ID]] to use one): ${more.map((a) => `${a.name} (${a.id})`).join(", ")}.`);
  return lines;
}
