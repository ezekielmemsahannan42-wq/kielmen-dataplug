/**
 * Kielmen 636 Dataplug — Payment, DataMart Delivery and Agent API
 *
 * Required Render environment variables:
 * DATABASE_URL
 * PAYSTACK_SECRET_KEY
 * PAYSTACK_CUSTOMER_EMAIL
 * DATAMART_API_KEY
 * DATAMART_PURCHASES_ENABLED=true
 * OWNER_SECRET
 * AGENT_TOKEN_SECRET
 *
 * Never expose secret keys in frontend code.
 */

"use strict";

const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");
const crypto = require("crypto");
const calculateAgentTotalProfit = require("./agent-profit");
const {
  calculateNextPayout
} = require("./next-payout");
const smsSystem = require("./sms-system");
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const PAYSTACK_CUSTOMER_EMAIL = process.env.PAYSTACK_CUSTOMER_EMAIL;
const DATAMART_API_KEY = process.env.DATAMART_API_KEY;
const WITHDRAWALS_ENABLED =
  String(process.env.WITHDRAWALS_ENABLED || "false").toLowerCase() === "true";

const DATAMART_PURCHASES_ENABLED =
  String(process.env.DATAMART_PURCHASES_ENABLED || "").toLowerCase() === "true";

const FRONTEND_ORIGIN =
  process.env.FRONTEND_ORIGIN ||
  "https://kielmen.com";

const FRONTEND_BASE_URL =
  "https://kielmen.com";

const AGENT_TOKEN_SECRET = process.env.AGENT_TOKEN_SECRET || "";
const OWNER_SECRET = process.env.OWNER_SECRET || "";
// EMAIL NOTIFICATION SETTINGS
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const OWNER_NOTIFICATION_EMAIL = process.env.OWNER_NOTIFICATION_EMAIL || "ezekielmensahannan42@gmail.com";
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL || "";

if (!DATABASE_URL) {
  console.error("Missing DATABASE_URL");
}

if (!PAYSTACK_SECRET_KEY) {
  console.error("Missing PAYSTACK_SECRET_KEY");
}

if (!PAYSTACK_CUSTOMER_EMAIL) {
  console.error("Missing PAYSTACK_CUSTOMER_EMAIL");
}

if (AGENT_TOKEN_SECRET.length < 32) {
  console.error("AGENT_TOKEN_SECRET must be at least 32 characters.");
}

const pool = new Pool({
  connectionString: DATABASE_URL,

  ssl:
    DATABASE_URL &&
    !/localhost|127\.0\.0\.1/i.test(DATABASE_URL)
      ? { rejectUnauthorized: false }
      : false,

  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

app.use(
  cors({
    origin(origin, callback) {
      if (
        !origin ||
        origin === FRONTEND_ORIGIN ||
        origin === "https://ezekielmemsahannan42-wq.github.io"
      ) {
        return callback(null, true);
      }

      return callback(new Error("Origin not allowed by CORS"));
    },

    methods: ["GET", "POST", "PUT", "PATCH", "OPTIONS"],

    allowedHeaders: [
  "Content-Type",
  "Authorization",
  "X-Requested-With",
  "Idempotency-Key"
]
  })
);

app.use(
  express.json({
    limit: "12mb",
    verify: (req, res, buffer) => {
      req.rawBody = Buffer.from(buffer);
    }
  })
);

// ============================================================
// 1. PUBLIC CUSTOMER PRICES — GHS
// ============================================================

const PRICES = {
  MTN: {
    "1GB": 4.70,
    "2GB": 9.70,
    "3GB": 14.50,
    "4GB": 20.00,
    "5GB": 26.00,
    "6GB": 32.00,
    "8GB": 43.00,
    "10GB": 49.00,
    "15GB": 69.00,
    "20GB": 99.00,
    "25GB": 140.00,
    "30GB": 155.00,
    "40GB": 199.00,
    "50GB": 240.00
  },

  TELECEL: {
    "10GB": 45.00,
    "15GB": 62.00,
    "20GB": 82.00,
    "25GB": 101.00,
    "30GB": 124.00,
    "40GB": 170.00,
    "50GB": 210.00,
    "100GB": 420.00
  },

  AIRTELTIGO: {
    "1GB": 5.00,
    "2GB": 9.20,
    "5GB": 22.00,
    "10GB": 41.00,
    "20GB": 78.00,
    "30GB": 115.00,
    "50GB": 188.00
  }

  // MTN_MASHUP will be loaded dynamically
  // from the DataMart MashUp packages API.
};

// ============================================================
// 2. FIXED AGENT BASE PRICES — GHS
// Agents may choose their own selling prices.
// ============================================================

const AGENT_BASE_PRICES = {
  MTN: {
    "1GB": 4.50,
    "2GB": 9.00,
    "3GB": 13.50,
    "4GB": 17.50,
    "5GB": 22.00,
    "6GB": 26.00,
    "8GB": 34.00,
    "10GB": 42.00,
    "15GB": 61.00,
    "20GB": 81.50,
    "25GB": 98.00,
    "30GB": 120.00,
    "40GB": 160.00,
    "50GB": 199.00
  },

  TELECEL: {
    "10GB": 39.50,
    "15GB": 59.75,
    "20GB": 79.00,
    "25GB": 98.25,
    "30GB": 117.50,
    "35GB": 136.75,
    "40GB": 157.00,
    "45GB": 175.25,
    "50GB": 194.00,
    "100GB": 387.00
  },

  AIRTELTIGO: {
    "1GB": 4.45,
    "2GB": 8.99,
    "3GB": 14.00,
    "4GB": 17.50,
    "5GB": 20.50,
    "6GB": 24.50,
    "8GB": 31.50,
    "10GB": 39.50,
    "12GB": 46.50,
    "15GB": 59.50,
    "25GB": 97.00,
    "30GB": 117.00,
    "40GB": 153.00,
    "50GB": 192.00
  }
};

const SUPPLIER_NETWORKS = {
  MTN: "YELLO",
  TELECEL: "TELECEL",
  AIRTELTIGO: "AT_PREMIUM"
};

// ============================================================
// 3. GENERAL HELPERS
// ============================================================
// ============================================================
// OWNER EMAIL NOTIFICATION HELPER
// Sends email notifications without interrupting normal operations.
// ============================================================

async function sendOwnerNotification(subject, message) {
  try {
    if (
      !RESEND_API_KEY ||
      !OWNER_NOTIFICATION_EMAIL ||
      !RESEND_FROM_EMAIL
    ) {
      console.log("Owner email notification skipped: Email settings missing.");
      return false;
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: RESEND_FROM_EMAIL,
        to: [OWNER_NOTIFICATION_EMAIL],
        subject: subject,
        text: message
      })
    });

    const result = await response.json();

    if (!response.ok) {
      console.error("Owner email notification failed:", result);
      return false;
    }

    console.log("Owner email notification sent:", result.id);
    return true;

  } catch (error) {
    console.error("Owner email notification error:", error.message);
    return false;
  }
}

function normalizeNetwork(value) {
  const raw = String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[\s_-]/g, "");

  if (raw === "MTN" || raw === "YELLO") {
    return "MTN";
  }

  if (
    raw === "MTNMASHUP" ||
    raw === "MASHUP"
  ) {
    return "MTN_MASHUP";
  }

  if (raw === "TELECEL" || raw === "VODAFONE") {
    return "TELECEL";
  }

  if (
    raw === "AIRTELTIGO" ||
    raw === "ATPREMIUM" ||
    raw === "AIRTEL"
  ) {
    return "AIRTELTIGO";
  }

  return "";
}

function normalizeBundle(value) {
  const raw = String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");

  const match = raw.match(/^(\d+(?:\.\d+)?)GB?$/);

  if (!match) {
    return "";
  }

  return `${Number(match[1])}GB`;
}

function normalizePhone(value) {
  let phone = String(value || "")
    .replace(/[^\d+]/g, "");

  if (phone.startsWith("+233")) {
    phone = "0" + phone.slice(4);
  } else if (phone.startsWith("233")) {
    phone = "0" + phone.slice(3);
  }

  return phone;
}
function createStoreSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/g, "");
}

function validGhanaPhone(value) {
  return /^0\d{9}$/.test(normalizePhone(value));
}

function amountToPesewas(cedis) {
  return Math.round(Number(cedis) * 100);
}

function safeEqualText(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));

  return (
    left.length === right.length &&
    crypto.timingSafeEqual(left, right)
  );
}

// ============================================================
// 4. DATABASE TABLES AND MIGRATIONS
// ============================================================

async function createOrdersTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      reference VARCHAR(100) UNIQUE NOT NULL,
      email VARCHAR(255),
      phone VARCHAR(20) NOT NULL,
      network VARCHAR(30) NOT NULL,
      bundle VARCHAR(30) NOT NULL,
      amount NUMERIC(10,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      delivery_status VARCHAR(30)
        NOT NULL DEFAULT 'not_started',
      supplier_reference VARCHAR(150),
      supplier_response JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Ensure columns exist in existing databases.
  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivery_status
    VARCHAR(30) NOT NULL DEFAULT 'not_started'
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS supplier_reference VARCHAR(150)
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS supplier_response JSONB
  `);
    // ============================================================
  // DATAMART REFUND RECOVERY HISTORY
  // ============================================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS order_recovery_attempts (
      id BIGSERIAL PRIMARY KEY,

      order_reference VARCHAR(100) NOT NULL
        REFERENCES orders(reference) ON DELETE CASCADE,

      attempt_number INTEGER NOT NULL,

      old_supplier_reference VARCHAR(150),

      new_supplier_reference VARCHAR(150),

      idempotency_key VARCHAR(200) UNIQUE NOT NULL,

      attempt_status VARCHAR(30) NOT NULL DEFAULT 'submitting',

      response JSONB,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      UNIQUE(order_reference, attempt_number)
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
    order_recovery_attempts_order_idx
    ON order_recovery_attempts(order_reference)
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS updated_at
    TIMESTAMPTZ NOT NULL DEFAULT NOW()
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS agent_base_price NUMERIC(10,2)
  `);

  await pool.query(`
    UPDATE orders
    SET delivered_at = updated_at
    WHERE delivery_status = 'delivered'
      AND delivered_at IS NULL
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS supplier_cost NUMERIC(10,2)
  `);

  // Link orders to agents only after the agents table exists.
  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS agent_id BIGINT
    REFERENCES agents(id) ON DELETE SET NULL
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_agent_id_idx
    ON orders(agent_id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_created_at_idx
    ON orders (created_at DESC)
  `);

  // Generate unique store slugs for existing agents.
  const agentsWithoutSlugs = await pool.query(`
    SELECT id, business_name
    FROM agents
    WHERE store_slug IS NULL OR store_slug = ''
    ORDER BY id ASC
  `);

  for (const agent of agentsWithoutSlugs.rows) {
    const baseSlug =
      createStoreSlug(agent.business_name) ||
      `agent_${agent.id}`;

    let storeSlug = baseSlug;
    let suffix = 2;

    while (true) {
      const existingSlug = await pool.query(
        `
          SELECT id
          FROM agents
          WHERE store_slug = $1
            AND id <> $2
          LIMIT 1
        `,
        [storeSlug, agent.id]
      );

      if (!existingSlug.rowCount) {
        break;
      }

      storeSlug = `${baseSlug}_${suffix}`;
      suffix++;
    }

    await pool.query(
      `
        UPDATE agents
        SET store_slug = $1,
            updated_at = NOW()
        WHERE id = $2
      `,
      [storeSlug, agent.id]
    );
  }

  // Enforce uniqueness for future agent registrations.
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS agents_store_slug_unique_idx
    ON agents(store_slug)
    WHERE store_slug IS NOT NULL
  `);
    }

async function createAgentTables() {
  await createAgentStoreSlugHistoryTable();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agents (
      id BIGSERIAL PRIMARY KEY,
      agent_code VARCHAR(30) UNIQUE NOT NULL,
      full_name VARCHAR(100) NOT NULL,
      business_name VARCHAR(100) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      phone VARCHAR(20) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (
          status IN (
            'pending',
            'approved',
            'rejected',
            'suspended'
          )
        ),
      store_description VARCHAR(200) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Add the store slug column to existing databases.
  await pool.query(`
    ALTER TABLE agents
    ADD COLUMN IF NOT EXISTS store_slug VARCHAR(100)
  `);

  // Agent profile contact and social links.
    await pool.query(`
    ALTER TABLE agents
    ADD COLUMN IF NOT EXISTS whatsapp_group_link
    VARCHAR(500) NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE agents
    ADD COLUMN IF NOT EXISTS whatsapp_number
    VARCHAR(25) NOT NULL DEFAULT ''
  `);

  await pool.query(`
    ALTER TABLE agents
    ADD COLUMN IF NOT EXISTS whatsapp_channel
    VARCHAR(500) NOT NULL DEFAULT ''
  `);

  await pool.query(`
    ALTER TABLE agents
    ADD COLUMN IF NOT EXISTS social_link
    VARCHAR(500) NOT NULL DEFAULT ''
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_prices (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL
        REFERENCES agents(id) ON DELETE CASCADE,
      network VARCHAR(30) NOT NULL,
      bundle VARCHAR(30) NOT NULL,
      selling_price NUMERIC(10,2) NOT NULL
        CHECK (selling_price >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(agent_id, network, bundle)
    )
  `);

    await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_withdrawals (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id),
      amount NUMERIC(10,2) NOT NULL CHECK (amount >= 10),
      phone VARCHAR(20) NOT NULL,
      provider VARCHAR(30) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      transfer_reference VARCHAR(100) UNIQUE,
      transfer_code VARCHAR(100),
      failure_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE agent_withdrawals
    DROP CONSTRAINT IF EXISTS agent_withdrawals_status_check
  `);

  await pool.query(`
    ALTER TABLE agent_withdrawals
    ADD CONSTRAINT agent_withdrawals_status_check
    CHECK (
      status IN (
        'pending',
        'processing',
        'approved',
        'rejected',
        'paid',
        'failed'
      )
    )
  `);

  await pool.query(`
    ALTER TABLE agent_withdrawals
    ADD COLUMN IF NOT EXISTS transfer_reference VARCHAR(100)
  `);

  await pool.query(`
    ALTER TABLE agent_withdrawals
    ADD COLUMN IF NOT EXISTS transfer_code VARCHAR(100)
  `);

  await pool.query(`
    ALTER TABLE agent_withdrawals
    ADD COLUMN IF NOT EXISTS failure_reason TEXT
  `);

  // Record when a withdrawal request is reviewed.
  await pool.query(`
    ALTER TABLE agent_withdrawals
    ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ
  `);

  
  await pool.query(`
    CREATE INDEX IF NOT EXISTS agents_status_idx
    ON agents(status)
  `);

  // ============================================================
  // KIELMEN AGENT WALLET TABLES
  // ============================================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_wallets (
      agent_id BIGINT PRIMARY KEY
        REFERENCES agents(id) ON DELETE CASCADE,
      balance NUMERIC(12,2) NOT NULL DEFAULT 0
        CHECK (balance >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_wallet_deposits (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id),
      reference VARCHAR(100) UNIQUE NOT NULL,
      deposit_amount NUMERIC(12,2) NOT NULL,
      fee_amount NUMERIC(12,2) NOT NULL,
      total_amount NUMERIC(12,2) NOT NULL,
      payment_method VARCHAR(20) NOT NULL,
      payment_phone VARCHAR(20),
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      paystack_status VARCHAR(40),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      credited_at TIMESTAMPTZ
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_wallet_transactions (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id),
      reference VARCHAR(100) UNIQUE NOT NULL,
      transaction_type VARCHAR(30) NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      description VARCHAR(255) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      agent_wallet_transactions_agent_idx
    ON agent_wallet_transactions(agent_id, created_at DESC)
  `);
}

async function createAgentStoreSlugHistoryTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_store_slug_history (
      id SERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL
        REFERENCES agents(id) ON DELETE CASCADE,
      store_slug VARCHAR(100) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}
  // ============================================================
// AGENT PASSWORD RESET TABLE
// ============================================================

async function createPasswordResetTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_password_resets (
      id BIGSERIAL PRIMARY KEY,

      agent_id BIGINT NOT NULL
        REFERENCES agents(id) ON DELETE CASCADE,

      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (
          status IN (
            'pending',
            'approved',
            'rejected',
            'completed',
            'expired'
          )
        ),

      code_hash TEXT,

      code_expires_at TIMESTAMPTZ,

      attempts INTEGER NOT NULL DEFAULT 0,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      reviewed_at TIMESTAMPTZ,

      used_at TIMESTAMPTZ
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      agent_password_resets_agent_id_idx
    ON agent_password_resets(agent_id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
      agent_password_resets_status_idx
    ON agent_password_resets(status)
  `);
}
// ============================================================
// WEBSITE SETTINGS — PERSISTENT OWNER CONTROLS
// ============================================================

async function createWebsiteSettingsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS website_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),

      whatsapp_link TEXT NOT NULL DEFAULT '',
      contact_number VARCHAR(30) NOT NULL DEFAULT '0533878548',

      announcement TEXT NOT NULL DEFAULT '',
      announcement_enabled BOOLEAN NOT NULL DEFAULT FALSE,

      colours JSONB NOT NULL DEFAULT
        '{"primary":"#d4a017","background":"#030712","accent":"#16a34a","text":"#ffffff"}'::jsonb,

      network_availability JSONB NOT NULL DEFAULT
        '{"MTN":true,"TELECEL":true,"AIRTELTIGO":true}'::jsonb,

      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    INSERT INTO website_settings (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
  `);
}
// ============================================================
// GLOBAL STORE APPEARANCE
// ============================================================

async function createStoreAppearanceTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS store_appearance (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      christmas_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      music_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      image_data BYTEA,
      image_type VARCHAR(100),
      music_data BYTEA,
      music_type VARCHAR(100),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    INSERT INTO store_appearance (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
  `);
}

// ============================================================
// 5. PAYSTACK API
// ============================================================

async function paystackRequest(
  path,
  method = "GET",
  body = undefined
) {
  if (!PAYSTACK_SECRET_KEY) {
    throw new Error("Paystack is not configured on the server.");
  }

  const response = await fetch(
    `https://api.paystack.co${path}`,
    {
      method,

      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        "Content-Type": "application/json"
      },

      ...(body ? { body: JSON.stringify(body) } : {})
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok || result.status !== true) {
    throw new Error(
      result.message ||
      `Paystack request failed (${response.status}).`
    );
  }

  return result.data;
}

// ============================================================
// 6. DATAMART API
// ============================================================

async function dataMartRequest(
  path,
  method = "GET",
  body = undefined,
  idempotencyKey = undefined
) {
  if (!DATAMART_API_KEY) {
    throw new Error("DataMart API key is missing on the server.");
  }

  const headers = {
    "X-API-Key": DATAMART_API_KEY,
    Accept: "application/json",
    "Content-Type": "application/json"
  };

  if (idempotencyKey) {
    headers["X-Idempotency-Key"] = idempotencyKey;
  }

  const response = await fetch(
    `https://api.datamartgh.shop${path}`,
    {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {})
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      result.message ||
      result.error ||
      `DataMart request failed (${response.status}).`
    );
  }

  if (
    result.success === false ||
    result.status === false ||
    result.error
  ) {
    throw new Error(
      result.message ||
      result.error ||
      "DataMart rejected the purchase."
    );
  }

  return result;
}

function supplierReferenceFrom(result) {
  const candidates = [
    // Prefer DataMart's actual supplier reference.
    result && result.data && result.data.reference,
    result && result.data && result.data.orderReference,
    result && result.data && result.data.order_reference,

    // Check alternative nested response fields.
    result && result.data && result.data.trackingId,

    // Check root-level fields only as fallbacks.
    result && result.reference,
    result && result.orderReference,
    result && result.order_reference,
    result && result.trackingId
  ];

  return (
    candidates.find(value => {
      if (typeof value !== "string") return false;

      const reference = value.trim();

      if (!reference) return false;

      // Never accept Kielmen's own order reference.
      if (/^K636-/i.test(reference)) return false;

      return true;
    })?.trim() || null
  );
}

async function purchaseDataFromSupplier(
  order,
  recoveryIdempotencyKey = null
) {
  if (!DATAMART_PURCHASES_ENABLED) {
    throw new Error(
      "Automatic DataMart purchases are disabled."
    );
  }

  if (!DATAMART_API_KEY) {
    throw new Error("DataMart API key is missing.");
  }

  const network = normalizeNetwork(order.network);
  const supplierNetwork = SUPPLIER_NETWORKS[network];
  const bundle = normalizeBundle(order.bundle);
  const phone = normalizePhone(order.phone);

  if (
    !supplierNetwork ||
    !bundle ||
    !validGhanaPhone(phone) ||
    !order.reference
  ) {
    throw new Error("Invalid order details for DataMart.");
  }

  const idempotencyKey =
    recoveryIdempotencyKey ||
    `kielmen-${order.reference}`;

  const result = await dataMartRequest(
    "/api/developer/purchase",
    "POST",
    {
      phoneNumber: phone,
      network: supplierNetwork,
      capacity: bundle.replace(/GB$/i, ""),
      gateway: "wallet"
    },
    idempotencyKey
  );

    const supplierReference = supplierReferenceFrom(result);

  if (!supplierReference) {
    throw new Error(
      "DataMart response did not include an order reference. Check DataMart before attempting another purchase."
    );
  }

  // DataMart returns the supplier cost in data.price.
  const supplierCost = Number(result?.data?.price);

  if (!Number.isFinite(supplierCost) || supplierCost < 0) {
    throw new Error(
      "DataMart response did not include a valid supplier price. Check the purchase response."
    );
  }

  // Save the supplier cost against the original Kielmen order.
  await pool.query(
    `UPDATE orders
     SET supplier_cost = $1
     WHERE reference = $2`,
    [supplierCost, order.reference]
  );

  return {
    supplierReference,
    supplierCost,
    raw: result
  };
}

async function getOrderByReference(reference) {
  const result = await pool.query(
    `
      SELECT
        reference,
        email,
        phone,
        network,
        bundle,
        amount,
        status,
        delivery_status,
        supplier_reference,
        created_at,
        updated_at
      FROM orders
      WHERE reference = $1
    `,
    [reference]
  );

  return result.rows[0] || null;
}

// ============================================================
// VERIFY AND CREDIT AGENT WALLET DEPOSIT
// ============================================================

async function processSuccessfulWalletDeposit(reference) {
  const found = await pool.query(
    `SELECT *
     FROM agent_wallet_deposits
     WHERE reference = $1`,
    [reference]
  );

  if (!found.rowCount) return null;

  const payment = await paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`
  );

  const deposit = found.rows[0];

  const expectedAmount =
    amountToPesewas(deposit.total_amount);

  if (
    payment.status !== "success" ||
    String(payment.reference || "") !== reference ||
    String(payment.currency || "").toUpperCase() !== "GHS" ||
    Number(payment.amount) !== expectedAmount
  ) {
    throw new Error("Wallet deposit payment verification failed.");
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const locked = await client.query(
      `SELECT *
       FROM agent_wallet_deposits
       WHERE reference = $1
       FOR UPDATE`,
      [reference]
    );

    if (!locked.rowCount) {
      throw new Error("Wallet deposit not found.");
    }

    const current = locked.rows[0];

    if (current.status === "successful") {
      await client.query("COMMIT");

      return {
        success: true,
        credited: true,
        alreadyCredited: true,
        reference
      };
    }

    if (current.status !== "pending") {
      throw new Error("Wallet deposit is not pending.");
    }

    await client.query(
      `INSERT INTO agent_wallets (agent_id, balance)
       VALUES ($1, 0)
       ON CONFLICT (agent_id) DO NOTHING`,
      [current.agent_id]
    );

    await client.query(
      `UPDATE agent_wallets
       SET balance = balance + $1,
           updated_at = NOW()
       WHERE agent_id = $2`,
      [current.deposit_amount, current.agent_id]
    );

    await client.query(
      `INSERT INTO agent_wallet_transactions
       (agent_id, reference, transaction_type, amount, description)
       VALUES ($1, $2, 'deposit', $3, $4)
       ON CONFLICT (reference) DO NOTHING`,
      [
        current.agent_id,
        `WALLET-${reference}`,
        current.deposit_amount,
        "Wallet deposit credited"
      ]
    );

    await client.query(
      `UPDATE agent_wallet_deposits
       SET status = 'successful',
           paystack_status = $1,
           credited_at = NOW()
       WHERE reference = $2`,
      [payment.status, reference]
    );

    await client.query("COMMIT");

    return {
      success: true,
      credited: true,
      alreadyCredited: false,
      reference
    };

  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;

  } finally {
    client.release();
  }
}

  // ============================================================
// AUTOMATIC PAYSTACK PAYMENT VERIFICATION + DATA DELIVERY
// ============================================================

async function processSuccessfulPayment(reference) {
  if (!reference || reference.length > 100) {
    throw new Error("Invalid payment reference.");
  }

  // Find the order created before checkout.
  const order = await getOrderByReference(reference);

  if (!order) {
    throw new Error(`Order not found: ${reference}`);
  }

  // Verify directly with Paystack. Never trust a browser
  // redirect or webhook payload alone.
  const payment = await paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`
  );

  const expectedAmount = amountToPesewas(order.amount);

  if (
    payment.status !== "success" ||
    String(payment.reference || "") !== reference ||
    String(payment.currency || "").toUpperCase() !== "GHS" ||
    Number(payment.amount) !== expectedAmount
  ) {
    throw new Error(
      `Paystack verification failed for ${reference}`
    );
  }

  // Atomically mark the order paid if it has not already
  // been marked paid.
  await pool.query(
    `
      UPDATE orders
      SET status = 'paid',
          updated_at = NOW()
      WHERE reference = $1
        AND status IN ('pending', 'initialization_failed')
    `,
    [reference]
  );

  // Atomically claim delivery. This prevents duplicate
  // webhook notifications from initiating another purchase.
  const claim = await pool.query(
    `
      UPDATE orders
      SET delivery_status = 'processing',
          updated_at = NOW()
      WHERE reference = $1
        AND status = 'paid'
        AND delivery_status = 'not_started'
      RETURNING
        reference,
        phone,
        network,
        bundle,
        amount
    `,
    [reference]
  );

  if (!claim.rowCount) {
    const latest = await getOrderByReference(reference);

    return {
      success: true,
      paid: true,
      reference,
      delivery_status: latest?.delivery_status || "unknown",
      message:
        "Payment verified. Delivery has already been claimed or processed."
    };
  }

  const paidOrder = claim.rows[0];

// Queue customer order confirmation SMS.
try {
  await smsSystem.enqueueOrderReceived(pool, paidOrder);

  console.log(
    "Order confirmation SMS queued:",
    reference
  );
} catch (smsError) {
  console.error(
    "Could not queue order confirmation SMS:",
    smsError.message
  );
}

try {
  // Automatically purchase the data bundle.
  const purchase = await purchaseDataFromSupplier(paidOrder);

        // Check DataMart's purchase response.
    const supplierData = purchase.raw?.data || {};
    const apiResponse = supplierData.apiResponse || {};

    const processingMethod = String(
      supplierData.processingMethod ||
      purchase.raw?.processingMethod ||
      apiResponse.processingMethod ||
      ""
    ).trim().toLowerCase();

    const supplierMessage = String(
      apiResponse.message ||
      supplierData.message ||
      purchase.raw?.message ||
      ""
    ).trim().toLowerCase();

    const supplierResponseText = JSON.stringify(
      purchase.raw
    ).toLowerCase();

    // Read DataMart's actual order status first.
const dataMartOrderStatus = String(
  supplierData.orderStatus ||
  supplierData.status ||
  supplierData.delivery_status ||
  ""
).trim().toLowerCase();

// Respect DataMart's explicit processing status.
const dataMartIsProcessing = [
  "processing",
  "in progress",
  "in_progress"
].includes(dataMartOrderStatus);

// Only mark On Hold when DataMart has not
// explicitly confirmed that the order is processing.
const isOnHold = !dataMartIsProcessing && (
  processingMethod === "manual" ||
  supplierMessage.includes("manual processing") ||
  supplierMessage.includes("stored for manual processing") ||
  supplierMessage.includes("verifying") ||
  supplierMessage.includes("on hold") ||
  supplierResponseText.includes("beneficiary not allowed") ||
  supplierResponseText.includes("stored for manual processing")
);

// Save the initial delivery status.
const initialDeliveryStatus = isOnHold
  ? "on_hold"
  : "processing";

    await pool.query(
      `
        UPDATE orders
        SET supplier_reference = $1,
            supplier_response = $2::jsonb,
            delivery_status = $3,
            updated_at = NOW()
        WHERE reference = $4
      `,
      [
        purchase.supplierReference,
        JSON.stringify(purchase.raw),
        initialDeliveryStatus,
        reference
      ]
    );

    console.log(
      "KIELMEN INITIAL DELIVERY STATUS:",
      reference,
      initialDeliveryStatus
    );

    return {
      success: true,
      paid: true,
      reference,
      delivery_status: initialDeliveryStatus,
      supplier_reference: purchase.supplierReference,
      message: isOnHold
        ? "Payment verified. Your order is on hold for verification."
        : "Payment verified and the data order was accepted for processing."
    };
  } catch (error) {
    console.error(
      "Automatic data delivery failed:",
      reference,
      error.message
    );

    await pool.query(
      `
        UPDATE orders
        SET delivery_status = 'failed',
            supplier_response = $1::jsonb,
            updated_at = NOW()
        WHERE reference = $2
      `,
      [
        JSON.stringify({
          message: error.message
        }),
        reference
      ]
    );

    return {
      success: true,
      paid: true,
      reference,
      delivery_status: "failed",
      message:
        "Payment received, but data delivery needs investigation. Do not pay again."
    };
  }
}


// ============================================================
// UNIFIED DATAMART STATUS MAPPING
// ========================================================
function mapDataMartOrderStatus(result) {
  const data = result?.data || {};
  const apiResponse = data.apiResponse || {};

  // Prioritize DataMart's actual order status.
  const statusRaw = String(
    data.orderStatus ||
    data.delivery_status ||
    data.status ||
    result?.orderStatus ||
    result?.delivery_status ||
    apiResponse.status ||
    ""
  ).trim().toLowerCase();

  const statusText = statusRaw.replace(/[_-]+/g, " ");

  const messageText = [
    data.message,
    result?.message,
    data.description,
    result?.description,
    apiResponse.message,
    apiResponse.description
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  // Confirmed successful delivery.
  if (
    [
      "delivered",
      "completed",
      "complete",
      "success",
      "successful"
    ].includes(statusRaw)
  ) {
    return "delivered";
  }

  if (statusText.includes("delivered")) {
    return "delivered";
  }

  // Refunded orders.
  if (statusRaw === "refunded") {
    return "refunded";
  }

  // Respect explicit processing status before
  // interpreting nested manual-processing messages.
  if (
    [
      "processing",
      "in progress",
      "in_progress"
    ].includes(statusRaw)
  ) {
    return "processing";
  }

  // Detect verification and hold statuses.
  if (
    statusText.includes("on hold") ||
    statusText.includes("verifying") ||
    statusText.includes("verification") ||
    messageText.includes("beneficiary not allowed") ||
    messageText.includes("not accepted yet") ||
    messageText.includes("temporarily rejected") ||
    messageText.includes("on hold")
  ) {
    return "on_hold";
  }

  // Confirmed final failure.
  if (
    [
      "failed",
      "rejected",
      "cancelled",
      "canceled"
    ].includes(statusRaw)
  ) {
    return "failed";
  }

  // Pending orders.
  if (
    ["pending", "waiting"].includes(statusRaw)
  ) {
    return "pending";
  }

  // Unknown status: preserve existing Kielmen status.
  return null;
}


// ============================================================
// REFRESH EXISTING DATAMART ORDER STATUS
// ============================================================

async function refreshSupplierOrderStatus(supplierReference) {
if (!supplierReference || !DATAMART_API_KEY) {
throw new Error(
"A DataMart supplier reference and API key are required."
);
}

const path =
"/api/developer/order-status/" +
encodeURIComponent(supplierReference);

const result = await dataMartRequest(path, "GET");

console.log(
"DATAMART STATUS RESPONSE:",
JSON.stringify(result, null, 2)
);

return {
status: mapDataMartOrderStatus(result),
raw: result
};
}

// ============================================================
// AUTOMATIC DATAMART DELIVERY STATUS SYNCHRONIZATION
// Checks existing supplier orders only.
// NEVER creates another purchase.
// ============================================================

let dataMartStatusWorkerRunning = false;

async function syncPendingDataMartOrders() {
if (dataMartStatusWorkerRunning || !DATAMART_API_KEY) {
return;
}

dataMartStatusWorkerRunning = true;

try {
const pendingOrders = await pool.query(
"SELECT reference, supplier_reference FROM orders WHERE status = 'paid' AND delivery_status IN ( 'pending', 'processing', 'on_hold', 'failed' ) AND supplier_reference IS NOT NULL AND TRIM(supplier_reference) <> '' ORDER BY updated_at ASC LIMIT 20"
);

for (const order of pendingOrders.rows) {
  try {
    // Check the existing supplier order only.
    const supplier = await refreshSupplierOrderStatus(
      order.supplier_reference
    );

    // Unknown status: do not overwrite the saved status.
    if (!supplier.status) {
      console.log(
        "DATAMART UNKNOWN STATUS - PRESERVED:",
        order.reference
      );

      continue;
    }

    const deliveryStatus = supplier.status;

    
    const update = await pool.query(
      `
        UPDATE orders
        SET
          delivery_status = $1::varchar(30),
          supplier_response = $2::jsonb,

          delivered_at = CASE
            WHEN $1::varchar(30) = 'delivered'
            THEN COALESCE(delivered_at, NOW())
            ELSE delivered_at
          END,

          updated_at = NOW()

        WHERE reference = $3
          AND supplier_reference = $4
          AND status = 'paid'
          AND delivery_status IN (
            'pending',
            'processing',
            'on_hold',
            'failed'
          )

        RETURNING reference, delivery_status
      `,
      [
        deliveryStatus,
        JSON.stringify(supplier.raw),
        order.reference,
        order.supplier_reference
      ]
    );


    if (update.rowCount) {
      console.log(
        "KIELMEN ORDER STATUS SYNCHRONIZED:",
        order.reference,
        "=>",
        deliveryStatus
      );
    }

  } catch (orderError) {
    console.error(
      "DataMart status synchronization failed:",
      order.reference,
      orderError.message
    );
  }
}

} catch (error) {
console.error(
"DataMart background synchronization error:",
error.message
);

} finally {
dataMartStatusWorkerRunning = false;
}
}

// ============================================================
// START AUTOMATIC DATAMART STATUS CHECKER
// ============================================================

function startDataMartStatusWorker() {
console.log(
"DataMart automatic delivery status checker started."
);

// First check shortly after server startup.
setTimeout(() => {
syncPendingDataMartOrders();
}, 10000);

// Continue checking every 30 seconds.
setInterval(() => {
syncPendingDataMartOrders();
}, 30000);
}

// ============================================================
// 7. AGENT AUTHENTICATION
// ============================================================

const agentSessions = new Map();
const ownerSessions = new Map();

function hashAgentPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);

    crypto.scrypt(password, salt, 64, (error, key) => {
      if (error) {
        return reject(error);
      }

      resolve(
        `${salt.toString("hex")}:${key.toString("hex")}`
      );
    });
  });
}

function verifyAgentPassword(password, stored) {
  return new Promise((resolve, reject) => {
    const parts = String(stored || "").split(":");

    if (parts.length !== 2) {
      return resolve(false);
    }

    const salt = Buffer.from(parts[0], "hex");
    const expected = Buffer.from(parts[1], "hex");

    crypto.scrypt(
      password,
      salt,
      expected.length,
      (error, key) => {
        if (error) {
          return reject(error);
        }

        resolve(
          key.length === expected.length &&
          crypto.timingSafeEqual(key, expected)
        );
      }
    );
  });
}

function requireAgent(req, res, next) {
  const auth = String(req.headers.authorization || "");

  const token = auth.startsWith("Bearer ")
    ? auth.slice(7)
    : "";

  const session = agentSessions.get(token);

  if (!session || session.expiresAt <= Date.now()) {
    if (token) {
      agentSessions.delete(token);
    }

    return res.status(401).json({
      success: false,
      message: "Please log in again."
    });
  }

  req.agentId = session.agentId;

  next();
}

async function requireApprovedAgent(req, res, next) {
  try {
    const result = await pool.query(
      "SELECT status FROM agents WHERE id = $1",
      [req.agentId]
    );

    if (
      !result.rowCount ||
      result.rows[0].status !== "approved"
    ) {
      return res.status(403).json({
        success: false,
        message: "Agent account is not approved."
      });
    }

    next();
  } catch (error) {
    console.error("Agent check:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not verify agent account."
    });
  }
}

function requireOwner(req, res, next) {
  const auth = String(req.headers.authorization || "");

  const token = auth.startsWith("Bearer ")
    ? auth.slice(7)
    : "";

  const session = ownerSessions.get(token);

  if (!session || session.expiresAt <= Date.now()) {
    if (token) {
      ownerSessions.delete(token);
    }

    return res.status(401).json({
      success: false,
      message: "Owner login required."
    });
  }

  next();
}
// ============================================================
// KIELMEN636 SMS ROUTES
// ============================================================

app.use(
  "/owner/sms",
  smsSystem.createSmsRouter({
    pool,
    requireOwner
  })
);

function requireWithdrawalsEnabled(req, res, next) {
  if (!WITHDRAWALS_ENABLED) {
    return res.status(503).json({
      success: false,
      message: "Withdrawals are temporarily disabled."
    });
  }

  next();
}
// ============================================================
// ============================================================
// 8. AGENT REGISTRATION — AUTOMATIC APPROVAL
// ============================================================

app.post("/agents/register", async (req, res) => {
  try {
    if (AGENT_TOKEN_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message:
          "Agent authentication is not configured. Please try again later."
      });
    }

    const fullName = String(
      req.body?.fullName || ""
    ).trim();

    const businessName = String(
      req.body?.businessName || ""
    ).trim();

    const email = String(
      req.body?.email || ""
    ).trim().toLowerCase();

    const phone = normalizePhone(req.body?.phone);

    const password = String(
      req.body?.password || ""
    );

    const storeDescription = String(
      req.body?.storeDescription || ""
    ).trim();

    if (
      fullName.length < 2 ||
      fullName.length > 100 ||
      businessName.length < 2 ||
      businessName.length > 100 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 255 ||
      !validGhanaPhone(phone) ||
      password.length < 12 ||
      password.length > 128 ||
      storeDescription.length > 200
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Enter valid details. Your password must contain at least 12 characters, and your phone number must be valid."
      });
    }

        const hash = await hashAgentPassword(password);

    const code =
      "K636-" +
      crypto.randomBytes(6).toString("hex").toUpperCase();

    const baseSlug =
      createStoreSlug(businessName) || `agent_${Date.now()}`;

    let storeSlug = baseSlug;
    let suffix = 2;

    while (true) {
      const existingSlug = await pool.query(
        `
          SELECT id
          FROM agents
          WHERE store_slug = $1
          LIMIT 1
        `,
        [storeSlug]
      );

      if (!existingSlug.rowCount) {
        break;
      }

      storeSlug = `${baseSlug}_${suffix}`;
      suffix++;
    }

    const result = await pool.query(
      `
        INSERT INTO agents (
          agent_code,
          full_name,
          business_name,
          store_slug,
          email,
          phone,
          password_hash,
          store_description,
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'approved')
        RETURNING
          id,
          agent_code,
          full_name,
          business_name,
          store_slug,
          email,
          phone,
          status,
          created_at
      `,
      [
        code,
        fullName,
        businessName,
        storeSlug,
        email,
        phone,
        hash,
        storeDescription
      ]
    );

        const registeredAgent = result.rows[0];

    return res.status(201).json({
      success: true,
      message:
        "Registration successful! Your account is ready. You can log in now.",

      agent: {
        id: registeredAgent.id,
        agentCode: registeredAgent.agent_code,
        fullName: registeredAgent.full_name,
        businessName: registeredAgent.business_name,
        storeSlug: registeredAgent.store_slug,
        email: registeredAgent.email,
        phone: registeredAgent.phone,
        status: registeredAgent.status,
        createdAt: registeredAgent.created_at
      }
    });

  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message:
          "This email address or phone number is already registered."
      });
    }

    console.error(
      "Agent registration:",
      error.message
    );

    return res.status(500).json({
      success: false,
      message: "Registration failed. Please try again."
    });
  }
});

// ============================================================
// 9. AGENT LOGIN
// ============================================================

app.post("/agents/login", async (req, res) => {
  try {
    if (AGENT_TOKEN_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message: "Agent authentication is not configured."
      });
    }

    const email = String(
      req.body?.email || ""
    ).trim().toLowerCase();

    const password = String(
      req.body?.password || ""
    );

    const result = await pool.query(
      "SELECT * FROM agents WHERE email = $1",
      [email]
    );

    if (
      !result.rowCount ||
      !(await verifyAgentPassword(
        password,
        result.rows[0].password_hash
      ))
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const agent = result.rows[0];

    if (agent.status !== "approved") {
      return res.status(403).json({
        success: false,
        status: agent.status,
        message:
          agent.status === "pending"
            ? "Waiting for owner approval."
            : "Account cannot log in. Contact the owner."
      });
    }

    const token = crypto.randomBytes(32).toString("hex");

    agentSessions.set(token, {
      agentId: String(agent.id),
      expiresAt: Date.now() + 4 * 60 * 60 * 1000
    });

    res.json({
      success: true,
      token,
      expiresIn: 14400,

            agent: {
        id: agent.id,
        agentCode: agent.agent_code,
        fullName: agent.full_name,
        businessName: agent.business_name,
        storeSlug: agent.store_slug || "",
        email: agent.email,
        phone: agent.phone,
        status: agent.status
            }
    });
  } catch (error) {
    console.error("Agent login:", error.message);

    res.status(500).json({
      success: false,
      message: "Login failed."
    });
  }
});

app.post("/agents/logout", requireAgent, (req, res) => {
  const token = req.headers.authorization.slice(7);

  agentSessions.delete(token);

  res.json({ success: true });
});

app.get(
  "/agents/me",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
            id,
            agent_code,
            full_name,
            business_name,
            email,
            phone,
            status,
            store_description,
            created_at
          FROM agents
          WHERE id = $1
        `,
        [req.agentId]
      );

      res.json({
        success: true,
        agent: result.rows[0]
      });
    } catch (error) {
      console.error("Agent profile:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load agent profile."
      });
    }
  }
);
// ============================================================
// AGENT PROFILE: LOAD, UPDATE AND CHANGE PASSWORD
// ============================================================

// Load the logged-in agent's profile
app.get(
  "/agents/profile",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
            id,
            agent_code,
            full_name,
            business_name,
            email,
            phone,
            store_slug,
            store_description,
            whatsapp_number,
            whatsapp_channel,
            whatsapp_group_link,
            social_link
          FROM agents
          WHERE id = $1
        `,
        [req.agentId]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent profile not found."
        });
      }

      const a = result.rows[0];

      return res.json({
        success: true,
        profile: {
          fullName: a.full_name,
          businessName: a.business_name,
          email: a.email,
          phone: a.phone,
          storeSlug: a.store_slug,
          description: a.store_description,

          whatsappNumber: a.whatsapp_number || "",

          whatsappGroupLink:
            a.whatsapp_group_link || "",

          whatsappChannel:
            a.whatsapp_channel || "",

          whatsappChannelLink:
            a.whatsapp_channel || "",

          socialLink: a.social_link || "",

          agentCode: a.agent_code
        }
      });

    } catch (error) {
      console.error("Load agent profile:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load your profile."
      });
    }
  }
);


// Save changes to the logged-in agent's profile
app.put(
  "/agents/profile",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const fullName = String(
        req.body?.fullName || ""
      ).trim();

      const businessName = String(
        req.body?.businessName || ""
      ).trim();

      const email = String(
        req.body?.email || ""
      ).trim().toLowerCase();

      const phone = normalizePhone(req.body?.phone);

      const whatsappNumber = String(
        req.body?.whatsappNumber || ""
      ).trim();

      // Accept the dashboard's exact field names.
      const whatsappGroupLink = String(
        req.body?.whatsappGroupLink ||
        req.body?.whatsapp_group_link ||
        ""
      ).trim();

      const whatsappChannel = String(
        req.body?.whatsappChannelLink ||
        req.body?.whatsappChannel ||
        req.body?.whatsapp_channel ||
        ""
      ).trim();

      const socialLink = String(
        req.body?.socialLink || ""
      ).trim();

      const description = String(
        req.body?.description || ""
      ).trim();

      // Validate profile information.
      if (
        fullName.length < 2 ||
        fullName.length > 100 ||
        businessName.length < 2 ||
        businessName.length > 100 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        email.length > 255 ||
        !validGhanaPhone(phone) ||
        whatsappNumber.length > 25 ||
        whatsappGroupLink.length > 500 ||
        whatsappChannel.length > 500 ||
        socialLink.length > 500 ||
        description.length > 200
      ) {
        return res.status(400).json({
          success: false,
          message: "Please check your details and try again."
        });
      }

      // Validate WhatsApp group invitation link.
      if (whatsappGroupLink) {
        try {
          const groupUrl = new URL(whatsappGroupLink);

          if (
            groupUrl.protocol !== "https:" ||
            groupUrl.hostname.toLowerCase() !==
              "chat.whatsapp.com"
          ) {
            throw new Error("Invalid group link");
          }
        } catch {
          return res.status(400).json({
            success: false,
            message:
              "Enter a valid WhatsApp Group link beginning with https://chat.whatsapp.com/"
          });
        }
      }

      // Validate WhatsApp channel link.
      if (whatsappChannel) {
        try {
          const channelUrl = new URL(whatsappChannel);

          if (
            channelUrl.protocol !== "https:" ||
            ![
              "whatsapp.com",
              "www.whatsapp.com"
            ].includes(channelUrl.hostname.toLowerCase()) ||
            !channelUrl.pathname.startsWith("/channel/")
          ) {
            throw new Error("Invalid channel link");
          }
        } catch {
          return res.status(400).json({
            success: false,
            message:
              "Enter a valid WhatsApp Channel link beginning with https://whatsapp.com/channel/"
          });
        }
      }

      // Validate social media link.
      if (
        socialLink &&
        !/^https?:\/\/\S+$/i.test(socialLink)
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid social media URL."
        });
      }

      const newStoreSlug = createStoreSlug(businessName);

      if (!newStoreSlug) {
        return res.status(400).json({
          success: false,
          message:
            "Please enter a valid business name for your store link."
        });
      }

      const client = await pool.connect();

      let result;

      try {
        await client.query("BEGIN");

        const currentResult = await client.query(
          `
            SELECT id, store_slug
            FROM agents
            WHERE id = $1
            FOR UPDATE
          `,
          [req.agentId]
        );

        if (!currentResult.rowCount) {
          await client.query("ROLLBACK");

          return res.status(404).json({
            success: false,
            message: "Agent account not found."
          });
        }

        const currentSlug =
          currentResult.rows[0].store_slug;

        const slugCheck = await client.query(
          `
            SELECT id
            FROM agents
            WHERE store_slug = $1
              AND id <> $2
          `,
          [newStoreSlug, req.agentId]
        );

        if (slugCheck.rowCount) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "That store link is already being used. Please choose another business name."
          });
        }

        if (
          currentSlug &&
          currentSlug !== newStoreSlug
        ) {
          await client.query(
            `
              INSERT INTO agent_store_slug_history
                (agent_id, store_slug)
              VALUES ($1, $2)
              ON CONFLICT (store_slug) DO NOTHING
            `,
            [req.agentId, currentSlug]
          );
        }

        // Save profile and both WhatsApp links.
        result = await client.query(
          `
            UPDATE agents
            SET
              full_name = $1,
              business_name = $2,
              store_slug = $3,
              email = $4,
              phone = $5,
              whatsapp_number = $6,
              whatsapp_group_link = $7,
              whatsapp_channel = $8,
              social_link = $9,
              store_description = $10,
              updated_at = NOW()
            WHERE id = $11
            RETURNING
              id,
              agent_code,
              full_name,
              business_name,
              email,
              phone,
              store_slug,
              store_description,
              whatsapp_number,
              whatsapp_group_link,
              whatsapp_channel,
              social_link
          `,
          [
            fullName,
            businessName,
            newStoreSlug,
            email,
            phone,
            whatsappNumber,
            whatsappGroupLink,
            whatsappChannel,
            socialLink,
            description,
            req.agentId
          ]
        );

        await client.query("COMMIT");

      } catch (error) {
        await client.query("ROLLBACK");
        throw error;

      } finally {
        client.release();
      }

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent account not found."
        });
      }

      const a = result.rows[0];

      return res.json({
        success: true,
        message:
          "Your profile and WhatsApp links have been saved successfully.",

        profile: {
          fullName: a.full_name,
          businessName: a.business_name,
          email: a.email,
          phone: a.phone,
          storeSlug: a.store_slug,
          description: a.store_description,

          whatsappNumber: a.whatsapp_number || "",

          whatsappGroupLink:
            a.whatsapp_group_link || "",

          whatsappChannel:
            a.whatsapp_channel || "",

          whatsappChannelLink:
            a.whatsapp_channel || "",

          socialLink: a.social_link || "",

          agentCode: a.agent_code
        }
      });

    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message:
            "That email address or phone number is already registered to another account."
        });
      }

      console.error(
        "Update agent profile:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not save your profile."
      });
    }
  }
);


// Change the logged-in agent's password
app.post(
  "/agents/change-password",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const currentPassword = String(
        req.body?.currentPassword || ""
      );

      const newPassword = String(
        req.body?.newPassword || ""
      );

      if (
        currentPassword.length === 0 ||
        newPassword.length < 12 ||
        newPassword.length > 128
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Enter your current password and a new password of at least 12 characters."
        });
      }

      const result = await pool.query(
        `
          SELECT id, password_hash
          FROM agents
          WHERE id = $1
        `,
        [req.agentId]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent account not found."
        });
      }

      const agent = result.rows[0];

      const matches = await verifyAgentPassword(
        currentPassword,
        agent.password_hash
      );

      if (!matches) {
        return res.status(400).json({
          success: false,
          message: "Your current password is incorrect."
        });
      }

      if (
        await verifyAgentPassword(
          newPassword,
          agent.password_hash
        )
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Your new password must be different from your current password."
        });
      }

      const newHash = await hashAgentPassword(newPassword);

      await pool.query(
        `
          UPDATE agents
          SET password_hash = $1,
              updated_at = NOW()
          WHERE id = $2
        `,
        [newHash, req.agentId]
      );

      // Invalidate existing sessions after a password change.
      for (const [token, session] of agentSessions) {
        if (String(session.agentId) === String(req.agentId)) {
          agentSessions.delete(token);
        }
      }

      return res.json({
        success: true,
        message:
          "Password changed successfully. Please log in again with your new password."
      });
    } catch (error) {
      console.error("Change agent password:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not change your password."
      });
    }
  }
);

// ============================================================
// ============================================================
// 10. PUBLIC AGENT STOREFRONT
// ============================================================
// TEMPORARY DIAGNOSTIC — remove after fixing the store link
app.get("/debug-agent-store/:slug", async (req, res) => {
  try {
    const search = String(req.params.slug || "")
      .trim()
      .toLowerCase();

    const result = await pool.query(`
      SELECT
        agent_code,
        business_name,
        store_slug,
        status
      FROM agents
      ORDER BY id DESC
      LIMIT 100
    `);

    const agents = result.rows.map(agent => ({
      agentCode: agent.agent_code,
      businessName: agent.business_name,
      storeSlug: agent.store_slug,
      status: agent.status
    }));

    return res.json({
      success: true,
      searchedSlug: search,
      totalAgents: agents.length,
      matchingAgents: agents.filter(agent => {
  const slug = String(agent.storeSlug || "").toLowerCase();
  const name = String(agent.businessName || "").toLowerCase();

  return (
    slug.includes("one-time") ||
    slug.includes("onetime") ||
    name.includes("one-time") ||
    name.includes("onetime")
  );
}),
      agents
    });
  } catch (error) {
    console.error("Agent store diagnostic:", error.message);

    return res.status(500).json({
      success: false,
      message: "Diagnostic failed. Check Render logs."
    });
  }
});

app.get("/agents/store/:code", async (req, res) => {
  try {
    const code = String(req.params.code || "")
      .trim()
      .toUpperCase();

    const result = await pool.query(
      `
        SELECT
          id,
          agent_code,
          whatsapp_group_link,
          business_name,
          store_description,
          phone,
          status
        FROM agents
        WHERE agent_code = $1
      `,
      [code]
    );

    if (
      !result.rowCount ||
      result.rows[0].status !== "approved"
    ) {
      return res.status(404).json({
        success: false,
        message: "Store not found or not active."
      });
    }

    const agent = result.rows[0];

    const prices = await pool.query(
      `
        SELECT network, bundle, selling_price
        FROM agent_prices
        WHERE agent_id = $1
        ORDER BY network, bundle
      `,
      [agent.id]
    );

    res.json({
      success: true,

      store: {
        agentCode: agent.agent_code,
        businessName: agent.business_name,
        description: agent.store_description,
        phone: agent.phone,
        whatsappGroupLink: agent.whatsapp_group_link || "",
        whatsapp: "https://wa.me/233" +
          agent.phone.replace(/^0/, "").replace(/\D/g, "")
      },

      prices: prices.rows.map(item => ({
        network: item.network,
        bundle: item.bundle,
        sellingPrice: Number(item.selling_price)
      }))
    });
  } catch (error) {
    console.error("Agent store:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not load agent store."
    });
  }
});

app.get("/agents/store-by-slug/:slug", async (req, res) => {
try {
const slug = String(req.params.slug || "")
.trim()
.toLowerCase();

if (!/^[a-z0-9_-]{1,100}$/.test(slug)) {
  return res.status(400).json({
    success: false,
    message: "Invalid store link."
  });
}

const result = await pool.query(
  `
    SELECT
      id,
      agent_code,
      business_name,
      store_slug,
      store_description,
      phone,
      whatsapp_group_link,
      status
    FROM agents
    WHERE store_slug = $1
      AND status = 'approved'
    LIMIT 1
  `,
  [slug]
);

if (!result.rowCount) {
  return res.status(404).json({
    success: false,
    message: "Store not found or not active."
  });
}

const agent = result.rows[0];

const prices = await pool.query(
  `
    SELECT network, bundle, selling_price
    FROM agent_prices
    WHERE agent_id = $1
    ORDER BY network, bundle
  `,
  [agent.id]
);

return res.json({
  success: true,
  store: {
    agentCode: agent.agent_code,
    businessName: agent.business_name,
    storeSlug: agent.store_slug,
    description: agent.store_description,
    phone: agent.phone,
    whatsappGroupLink: agent.whatsapp_group_link || "",
    whatsapp:
      "https://wa.me/233" +
      agent.phone.replace(/^0/, "").replace(/\D/g, "")
  },
  prices: prices.rows.map(item => ({
    network: item.network,
    bundle: item.bundle,
    sellingPrice: Number(item.selling_price)
  }))
});

} catch (error) {
console.error("Agent store lookup by slug:", error.message);

return res.status(500).json({
  success: false,
  message: "Could not load agent store."
});

}
});

// ============================================================
// PUBLIC LIST OF APPROVED AGENT STORES — FOR SEO SITEMAP
// ============================================================

app.get("/agents/public-stores", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        business_name,
        store_slug,
        updated_at
      FROM agents
      WHERE status = 'approved'
        AND store_slug IS NOT NULL
        AND TRIM(store_slug) <> ''
        AND store_slug ~ '^[a-z0-9_-]{1,100}$'
      ORDER BY business_name ASC
      LIMIT 50000
    `);

    const stores = result.rows.map(agent => ({
      businessName: agent.business_name,
      storeSlug: agent.store_slug,
      updatedAt: agent.updated_at
    }));

    res.set("Cache-Control", "public, max-age=300");

    return res.json({
      success: true,
      totalStores: stores.length,
      stores
    });

  } catch (error) {
    console.error("Public agent stores:", error.message);

    return res.status(500).json({
      success: false,
      message: "Could not load public agent stores."
    });
  }
});


// ============================================================
// 11. AGENT PRICES
// ============================================================

app.get(
  "/agents/prices",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT network, bundle, selling_price
          FROM agent_prices
          WHERE agent_id = $1
          ORDER BY network, bundle
        `,
        [req.agentId]
      );

      res.json({
        success: true,
        basePrices: AGENT_BASE_PRICES,

        prices: result.rows.map(item => ({
          network: item.network,
          bundle: item.bundle,
          sellingPrice: Number(item.selling_price)
        }))
      });
    } catch (error) {
      console.error("Agent prices:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load prices."
      });
    }
  }
);

app.put(
  "/agents/prices",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    const items = req.body?.prices;

    if (
      !Array.isArray(items) ||
      items.length < 1 ||
      items.length > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Provide 1 to 100 prices."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      for (const item of items) {
        const network = normalizeNetwork(item.network);
        const bundle = normalizeBundle(item.bundle);
        const sellingPrice = Number(item.sellingPrice);

        if (
          !network ||
          AGENT_BASE_PRICES[network]?.[bundle] === undefined ||
          !Number.isFinite(sellingPrice) ||
          sellingPrice < 0 ||
          Math.abs(sellingPrice * 100 - Math.round(sellingPrice * 100)) > 0.00000001
        ) {
          throw new Error(
            `Invalid price for ${item.network} ${item.bundle}.`
          );
        }

        await client.query(
          `
            INSERT INTO agent_prices (
              agent_id,
              network,
              bundle,
              selling_price
            )
            VALUES ($1,$2,$3,$4)
            ON CONFLICT (agent_id,network,bundle)
            DO UPDATE SET
              selling_price = EXCLUDED.selling_price,
              updated_at = NOW()
          `,
          [
            req.agentId,
            network,
            bundle,
            sellingPrice
          ]
        );
      }

      await client.query("COMMIT");

      res.json({
        success: true,
        message:
          "Selling prices saved. Prices below your base cost can cause a loss."
      });
    } catch (error) {
      await client.query("ROLLBACK");

      res.status(400).json({
        success: false,
        message: error.message
      });
    } finally {
      client.release();
    }
  }
);

// ============================================================
// 12. AGENT STATISTICS AND ORDERS
// ============================================================

// ============================================================
// ============================================================
// AGENT STATISTICS AND PROFIT
// ============================================================

      app.get(
  "/agents/stats",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
        WITH earnings AS (
          SELECT
            COUNT(*) AS total_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
            ) AS paid_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(delivery_status, '')))
                IN ('delivered', 'completed', 'success', 'successful')
            ) AS delivered_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(delivery_status, ''))) = 'processing'
            ) AS processing_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(delivery_status, '')))
                IN ('failed', 'rejected', 'cancelled', 'canceled')
            ) AS failed_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                AND LOWER(TRIM(COALESCE(delivery_status, '')))
                  IN ('processing', 'delivered', 'completed', 'success', 'successful')
                AND supplier_reference IS NOT NULL
            ) AS accepted_orders,

            COUNT(*) FILTER (
              WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                AND LOWER(TRIM(COALESCE(delivery_status, ''))) = 'processing'
                AND supplier_reference IS NOT NULL
            ) AS pending_delivery_orders,

            COUNT(DISTINCT phone) AS customers,

            COALESCE(
              SUM(amount) FILTER (
                WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
              ), 0
            ) AS total_sales,

           COALESCE(
  SUM(amount - agent_base_price) FILTER (
    WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
      AND agent_base_price IS NOT NULL
      AND LOWER(TRIM(COALESCE(delivery_status, ''))) <> 'refunded'
  ), 0
) AS estimated_profit, 

            COALESCE(
  SUM(amount - agent_base_price) FILTER (
    WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
      AND agent_base_price IS NOT NULL
      AND LOWER(TRIM(COALESCE(delivery_status, ''))) <> 'refunded'
      AND created_at < (
        date_trunc(
          'day',
          NOW() AT TIME ZONE 'Africa/Accra'
        ) AT TIME ZONE 'Africa/Accra'
      )
  ), 0
) AS previous_profit,

          COALESCE(
  SUM(amount - agent_base_price) FILTER (
    WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
      AND agent_base_price IS NOT NULL
      AND LOWER(TRIM(COALESCE(delivery_status, ''))) <> 'refunded'
      AND created_at >= (
        date_trunc(
          'day',
          NOW() AT TIME ZONE 'Africa/Accra'
        ) AT TIME ZONE 'Africa/Accra'
      )
  ), 0
) AS today_profit,

            COALESCE(
              SUM(amount - agent_base_price) FILTER (
                WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                  AND agent_base_price IS NOT NULL
                  AND supplier_reference IS NOT NULL
                  AND LOWER(TRIM(COALESCE(delivery_status, ''))) = 'processing'
              ), 0
            ) AS pending_delivery_profit

          FROM orders
          WHERE agent_id = $1
        ),

        reserved AS (
          SELECT
            COALESCE(
              SUM(amount) FILTER (
                WHERE LOWER(TRIM(COALESCE(status, '')))
                  IN ('pending', 'processing', 'approved', 'paid')
              ), 0
            ) AS reserved_amount,

            COALESCE(
              SUM(amount) FILTER (
                WHERE LOWER(TRIM(COALESCE(status, '')))
                  IN ('pending', 'processing', 'approved')
              ), 0
            ) AS pending_amount

          FROM agent_withdrawals
          WHERE agent_id = $1
        )

        SELECT
          earnings.*,
          reserved.reserved_amount,
          reserved.pending_amount,

          GREATEST(
            earnings.previous_profit - reserved.reserved_amount,
            0
          ) AS available_balance

        FROM earnings
        CROSS JOIN reserved
        `,
        [req.agentId]
      );

      const row = result.rows[0];

      const estimatedProfit = Number(row.estimated_profit);
      const previousProfit = Number(row.previous_profit);
      const todayProfit = Number(row.today_profit);

      res.json({
        success: true,
        stats: {
          totalOrders: Number(row.total_orders),
          paidOrders: Number(row.paid_orders),
          deliveredOrders: Number(row.delivered_orders),
          processingOrders: Number(row.processing_orders),
          failedOrders: Number(row.failed_orders),
          acceptedOrders: Number(row.accepted_orders),
          pendingDeliveryOrders: Number(row.pending_delivery_orders),
          totalSales: Number(row.total_sales),

          customers: Number(row.customers),

          estimatedProfit,
          estimatedMargin: estimatedProfit,

          confirmedProfit: estimatedProfit,
          todayProfit,
          pendingDeliveryProfit: Number(row.pending_delivery_profit),

          availableBalance: Number(row.available_balance),
          pendingWithdrawals: Number(row.pending_amount),

          currency: "GHS",
          timezone: "Africa/Accra"
        }
      });
    } catch (error) {
      console.error("Agent stats error:", error);

      res.status(500).json({
        success: false,
        message: "Could not calculate agent profits."
      });
    }
  }
);
// ============================================================
// AGENT: VIEW OWN ORDERS
// ============================================================

app.get(
  "/agents/orders",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
            reference,
            phone,
            network,
            bundle,
            amount,
            status,
            delivery_status,
            delivered_at,
            created_at,
            updated_at
          FROM orders
          WHERE agent_id = $1
          ORDER BY created_at DESC
          LIMIT 100
        `,
        [req.agentId]
      );

      return res.status(200).json({
        success: true,
        orders: result.rows.map(order => ({
          ...order,
          amount: Number(order.amount)
        }))
      });

    } catch (error) {
      console.error("Agent orders error:", {
        message: error.message,
        code: error.code,
        detail: error.detail
      });

      return res.status(500).json({
        success: false,
        message: "Could not load your orders.",
        errorCode: error.code || "UNKNOWN"
      });
    }
  }
);


// ============================================================
// AGENT WALLET API
// ============================================================

// GET WALLET BALANCE
app.get(
  "/agents/wallet",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      await pool.query(
        `INSERT INTO agent_wallets (agent_id, balance)
         VALUES ($1, 0)
         ON CONFLICT (agent_id) DO NOTHING`,
        [req.agentId]
      );

      const result = await pool.query(
        `SELECT balance
         FROM agent_wallets
         WHERE agent_id = $1`,
        [req.agentId]
      );

      return res.json({
        success: true,
        balance: Number(result.rows[0].balance)
      });

    } catch (error) {
      console.error("Agent wallet:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load wallet balance."
      });
    }
  }
);

// GET WALLET TRANSACTIONS
app.get(
  "/agents/wallet/transactions",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT reference, transaction_type,
                amount, description, created_at
         FROM agent_wallet_transactions
         WHERE agent_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [req.agentId]
      );

      return res.json({
        success: true,
        transactions: result.rows.map(item => ({
          ...item,
          amount: Number(item.amount)
        }))
      });

    } catch (error) {
      console.error("Wallet transactions:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load wallet transactions."
      });
    }
  }
);

// INITIALIZE WALLET DEPOSIT
app.post(
  "/agents/wallet/deposits/initialize",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    const depositAmount = Number(req.body?.amount);

    // The dashboard sends "momo".
    // Accept both names for compatibility.
    const submittedMethod = String(
      req.body?.method || "paystack"
    ).trim().toLowerCase();

    const method =
      submittedMethod === "momo" ||
      submittedMethod === "mtn_momo"
        ? "mtn_momo"
        : submittedMethod;

    const momoPhone = normalizePhone(req.body?.phone || "");

    if (
      !Number.isFinite(depositAmount) ||
      depositAmount < 1 ||
      Math.abs(
        depositAmount * 100 -
        Math.round(depositAmount * 100)
      ) > 0.000001
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid deposit of at least GH₵1.00."
      });
    }

    if (!["paystack", "mtn_momo"].includes(method)) {
      return res.status(400).json({
        success: false,
        message: "Choose Paystack or MTN MoMo."
      });
    }

    if (
      method === "mtn_momo" &&
      !validGhanaPhone(momoPhone)
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana MTN MoMo number."
      });
    }

    // 4.5% wallet deposit fee.
    const depositPesewas = amountToPesewas(depositAmount);
    const feePesewas = Math.round(depositPesewas * 0.045);
    const totalPesewas = depositPesewas + feePesewas;

    const fee = feePesewas / 100;
    const total = totalPesewas / 100;

    const reference =
      `K636W-${Date.now()}-` +
      crypto.randomBytes(5).toString("hex");

    try {
      const agentResult = await pool.query(
        `SELECT email
         FROM agents
         WHERE id = $1
           AND status = 'approved'`,
        [req.agentId]
      );

      if (!agentResult.rowCount) {
        return res.status(403).json({
          success: false,
          message: "Your agent account is not approved."
        });
      }

      await pool.query(
        `INSERT INTO agent_wallet_deposits
         (agent_id, reference, deposit_amount,
          fee_amount, total_amount, payment_method,
          payment_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          req.agentId,
          reference,
          depositPesewas / 100,
          fee,
          total,
          method,
          method === "mtn_momo" ? momoPhone : null
        ]
      );

      let payment;

      if (method === "mtn_momo") {
        payment = await paystackRequest(
          "/charge",
          "POST",
          {
            email: agentResult.rows[0].email,
            amount: totalPesewas,
            currency: "GHS",
            reference,
            mobile_money: {
              phone: momoPhone,
              provider: "mtn"
            },
            metadata: {
              purpose: "agent_wallet_deposit",
              agent_id: String(req.agentId),
              deposit_reference: reference
            }
          }
        );

        return res.json({
          success: true,
          reference,
          depositAmount: depositPesewas / 100,
          fee,
          total,
          paymentMethod: "momo",
          paymentStatus: payment.status,
          displayText:
            payment.display_text ||
            payment.message ||
            "Follow the payment instructions on your phone."
        });
      }

      payment = await paystackRequest(
        "/transaction/initialize",
        "POST",
        {
          email: agentResult.rows[0].email,
          amount: totalPesewas,
          currency: "GHS",
          reference,
          callback_url:
            `${FRONTEND_BASE_URL}/agent-dashboard.html?wallet_ref=` +
            encodeURIComponent(reference),
          metadata: {
            purpose: "agent_wallet_deposit",
            agent_id: String(req.agentId),
            deposit_reference: reference
          }
        }
      );

      return res.json({
        success: true,
        reference,
        depositAmount: depositPesewas / 100,
        fee,
        total,
        authorization_url: payment.authorization_url
      });

    } catch (error) {
      console.error("Wallet deposit initialize:", error.message);

      await pool.query(
        `UPDATE agent_wallet_deposits
         SET status = 'initialization_failed'
         WHERE reference = $1
           AND status = 'pending'`,
        [reference]
      ).catch(() => {});

      return res.status(502).json({
        success: false,
        message: "Could not start wallet payment."
      });
    }
  }
);

// CHECK WALLET DEPOSIT STATUS
app.get(
  "/agents/wallet/deposits/:reference/status",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    try {
      const reference = String(
        req.params.reference || ""
      ).trim();

      const result = await pool.query(
        `SELECT reference, deposit_amount,
                fee_amount, total_amount, status
         FROM agent_wallet_deposits
         WHERE reference = $1
           AND agent_id = $2`,
        [reference, req.agentId]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Deposit not found."
        });
      }

      let deposit = result.rows[0];

      if (deposit.status === "pending") {
        const processed =
          await processSuccessfulWalletDeposit(reference)
            .catch(() => null);

        if (processed?.credited) {
          deposit.status = "successful";
        }
      }

      return res.json({
        success: true,
        deposit
      });

    } catch (error) {
      console.error("Wallet deposit status:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not check deposit status."
      });
    }
  }
);

// ============================================================
// BUY DATA USING KIELMEN WALLET
// ============================================================

app.post(
  "/agents/buy-data/wallet",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    const network = normalizeNetwork(req.body?.network);
    const bundle = normalizeBundle(req.body?.bundle);
    const phone = normalizePhone(req.body?.phone);

    const amount = AGENT_BASE_PRICES[network]?.[bundle];

    if (
      !network ||
      !bundle ||
      amount === undefined ||
      !validGhanaPhone(phone)
    ) {
      return res.status(400).json({
        success: false,
        message: "Check the network, bundle and phone number."
      });
    }

    const reference =
      `K636AW-${Date.now()}-` +
      crypto.randomBytes(5).toString("hex");

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `INSERT INTO agent_wallets (agent_id, balance)
         VALUES ($1, 0)
         ON CONFLICT (agent_id) DO NOTHING`,
        [req.agentId]
      );

      const wallet = await client.query(
        `SELECT balance
         FROM agent_wallets
         WHERE agent_id = $1
         FOR UPDATE`,
        [req.agentId]
      );

      if (Number(wallet.rows[0].balance) < amount) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message: "Insufficient wallet balance."
        });
      }

      await client.query(
        `INSERT INTO orders
         (reference, email, phone, network, bundle,
          amount, status, delivery_status,
          agent_id, agent_base_price)
         SELECT $1, email, $2, $3, $4, $5,
                'paid', 'processing', id, $5
         FROM agents
         WHERE id = $6`,
        [
          reference,
          phone,
          network,
          bundle,
          amount,
          req.agentId
        ]
      );

      await client.query(
        `UPDATE agent_wallets
         SET balance = balance - $1,
             updated_at = NOW()
         WHERE agent_id = $2`,
        [amount, req.agentId]
      );

      await client.query(
        `INSERT INTO agent_wallet_transactions
         (agent_id, reference, transaction_type,
          amount, description)
         VALUES ($1,$2,'purchase',$3,$4)`,
        [
          req.agentId,
          `BUY-${reference}`,
          -amount,
          `${network} ${bundle} data purchase`
        ]
      );

      await client.query("COMMIT");

    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});

      console.error("Wallet purchase:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not create your data order."
      });

    } finally {
      client.release();
    }

    // Send the order to DataMart.
    try {
      const purchase = await purchaseDataFromSupplier({
        reference,
        phone,
        network,
        bundle,
        amount
      });

      const supplierData = purchase.raw?.data || {};
      const apiResponse = supplierData.apiResponse || {};
      const responseText =
        JSON.stringify(purchase.raw).toLowerCase();

      const onHold =
        String(
          supplierData.processingMethod ||
          purchase.raw?.processingMethod ||
          apiResponse.processingMethod ||
          ""
        ).toLowerCase() === "manual" ||
        responseText.includes("manual processing") ||
        responseText.includes("verifying") ||
        responseText.includes("on hold");

      const deliveryStatus = onHold
        ? "on_hold"
        : "processing";

      await pool.query(
        `UPDATE orders
         SET supplier_reference = $1,
             supplier_response = $2::jsonb,
             delivery_status = $3,
             updated_at = NOW()
         WHERE reference = $4
           AND agent_id = $5`,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          deliveryStatus,
          reference,
          req.agentId
        ]
      );

      return res.status(201).json({
        success: true,
        reference,
        amount,
        delivery_status: deliveryStatus,
        message: "Your order has been sent to DataMart."
      });

    } catch (error) {
      console.error(
        "Agent DataMart purchase:",
        reference,
        error.message
      );

      await pool.query(
        `UPDATE orders
         SET delivery_status = 'failed',
             supplier_response = $1::jsonb,
             updated_at = NOW()
         WHERE reference = $2
           AND agent_id = $3`,
        [
          JSON.stringify({ message: error.message }),
          reference,
          req.agentId
        ]
      ).catch(() => {});

      return res.status(502).json({
        success: false,
        paid: true,
        reference,
        message:
          "Your wallet was charged, but DataMart did not confirm delivery. Do not submit the order again. Contact support so the order can be checked."
      });
    }
  }
);

// ============================================================
// BUY DATA DIRECTLY WITH PAYSTACK
// ============================================================

app.post(
  "/agents/buy-data/paystack/initialize",
  requireAgent,
  requireApprovedAgent,
  async (req, res) => {
    const network = normalizeNetwork(req.body?.network);
    const bundle = normalizeBundle(req.body?.bundle);
    const phone = normalizePhone(req.body?.phone);

    const amount = AGENT_BASE_PRICES[network]?.[bundle];

    if (
      !network ||
      !bundle ||
      amount === undefined ||
      !validGhanaPhone(phone)
    ) {
      return res.status(400).json({
        success: false,
        message: "Check the network, bundle and phone number."
      });
    }

    try {
      const agentResult = await pool.query(
        `SELECT id, email
         FROM agents
         WHERE id = $1
           AND status = 'approved'`,
        [req.agentId]
      );

      if (!agentResult.rowCount) {
        return res.status(403).json({
          success: false,
          message: "Agent account is not approved."
        });
      }

      const reference =
        `K636AP-${Date.now()}-` +
        crypto.randomBytes(5).toString("hex");

      await pool.query(
        `INSERT INTO orders
         (reference, email, phone, network, bundle,
          amount, status, delivery_status,
          agent_id, agent_base_price)
         VALUES ($1,$2,$3,$4,$5,$6,
                 'pending','not_started',$7,$6)`,
        [
          reference,
          agentResult.rows[0].email,
          phone,
          network,
          bundle,
          amount,
          req.agentId
        ]
      );

      const payment = await paystackRequest(
        "/transaction/initialize",
        "POST",
        {
          email: agentResult.rows[0].email,
          amount: amountToPesewas(amount),
          currency: "GHS",
          reference,
          callback_url:
            `${FRONTEND_BASE_URL}/agent-dashboard.html?buy_ref=` +
            encodeURIComponent(reference),
          metadata: {
            purpose: "agent_data_purchase",
            agent_id: String(req.agentId),
            order_reference: reference,
            phone,
            network,
            bundle
          }
        }
      );

      return res.json({
        success: true,
        reference,
        amount,
        authorization_url: payment.authorization_url
      });

    } catch (error) {
      console.error("Agent Paystack purchase:", error.message);

      return res.status(502).json({
        success: false,
        message: "Could not start Paystack payment."
      });
    }
  }
);


// ============================================================
// AGENT: AUTOMATIC MOBILE MONEY WITHDRAWAL
// ============================================================

app.post(
  "/agents/withdrawals",
  requireAgent,
  requireApprovedAgent,
  requireWithdrawalsEnabled,
  async (req, res) => {
    const amount = Number(req.body?.amount);
    const phone = normalizePhone(req.body?.phone);
    const provider = String(req.body?.provider || "")
      .trim()
      .toUpperCase();

    if (
      !Number.isFinite(amount) ||
      amount < 10 ||
      amount > 1000 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter an amount between GH₵10 and GH₵1,000."
      });
    }

    if (!validGhanaPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana Mobile Money number."
      });
    }

    if (!["MTN", "TELECEL", "AIRTELTIGO"].includes(provider)) {
      return res.status(400).json({
        success: false,
        message: "Select a valid Mobile Money network."
      });
    }

    const client = await pool.connect();
    let withdrawalId = null;
    let transferAttempted = false;
    let transferReference = null;

    try {
      await client.query("BEGIN");

      // Lock the agent account to prevent simultaneous withdrawals.
      const agentResult = await client.query(
        `
          SELECT id, full_name
          FROM agents
          WHERE id = $1
            AND status = 'approved'
          FOR UPDATE
        `,
        [req.agentId]
      );

      if (!agentResult.rowCount) {
        await client.query("ROLLBACK");

        return res.status(403).json({
          success: false,
          message: "Your agent account is not approved."
        });
      }

      const agent = agentResult.rows[0];

      // Calculate previous-day earnings and today's withdrawals
      // using Ghana time.
      const balanceResult = await client.query(
        `
          WITH time_boundary AS (
            SELECT
              date_trunc(
                'day',
                NOW() AT TIME ZONE 'Africa/Accra'
              ) AT TIME ZONE 'Africa/Accra' AS today_start
          ),

          earnings AS (
            SELECT
              COALESCE(
                SUM(o.amount - o.agent_base_price) FILTER (
                  WHERE o.created_at < t.today_start
                ),
                0
              ) AS previous_earnings

            FROM orders o
            CROSS JOIN time_boundary t

            WHERE o.agent_id = $1
              AND LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
              AND o.agent_base_price IS NOT NULL
              AND LOWER(
                TRIM(COALESCE(o.delivery_status, ''))
              ) <> 'refunded'
          ),

          withdrawals AS (
            SELECT
              COALESCE(
                SUM(w.amount) FILTER (
                  WHERE LOWER(TRIM(w.status))
                    IN (
                      'pending',
                      'processing',
                      'approved',
                      'paid'
                    )
                ),
                0
              ) AS reserved_amount,

              COALESCE(
                SUM(w.amount) FILTER (
                  WHERE LOWER(TRIM(w.status))
                    IN (
                      'pending',
                      'processing',
                      'approved',
                      'paid'
                    )
                    AND w.created_at >= t.today_start
                ),
                0
              ) AS today_withdrawals

            FROM agent_withdrawals w
            CROSS JOIN time_boundary t
            WHERE w.agent_id = $1
          )

          SELECT
            earnings.previous_earnings,
            withdrawals.reserved_amount,
            withdrawals.today_withdrawals
          FROM earnings
          CROSS JOIN withdrawals
        `,
        [req.agentId]
      );

      const balance = balanceResult.rows[0];

      const previousEarnings = Number(
        balance.previous_earnings || 0
      );

      const reservedAmount = Number(
        balance.reserved_amount || 0
      );

      const todayWithdrawals = Number(
        balance.today_withdrawals || 0
      );

      const availableBalance = Math.max(
        0,
        previousEarnings - reservedAmount
      );

      const remainingDailyLimit = Math.max(
        0,
        1000 - todayWithdrawals
      );

      if (amount > availableBalance + 0.000001) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            `Insufficient available balance. Available: GH₵${availableBalance.toFixed(2)}.`
        });
      }

      if (amount > remainingDailyLimit + 0.000001) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            `Your remaining daily withdrawal limit is GH₵${remainingDailyLimit.toFixed(2)}.`
        });
      }

      // Save a unique reference BEFORE contacting Paystack.
      // This allows the webhook to identify the transfer.
      transferReference = `KIELMEN-WD-${crypto.randomUUID()}`;

      const withdrawalResult = await client.query(
        `
          INSERT INTO agent_withdrawals (
            agent_id,
            amount,
            phone,
            provider,
            status,
            transfer_reference
          )
          VALUES ($1, $2, $3, $4, 'pending', $5)
          RETURNING
            id,
            amount,
            phone,
            provider,
            status,
            transfer_reference,
            created_at
        `,
        [
          req.agentId,
          amount,
          phone,
          provider,
          transferReference
        ]
      );

      withdrawalId = withdrawalResult.rows[0].id;

      await client.query("COMMIT");

      // Get Paystack's active Ghana mobile-money networks.
      const banks = await paystackRequest(
        "/bank?currency=GHS&type=mobile_money"
      );

      const normalizeNetworkName = value =>
        String(value || "")
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, "");

      const networkAliases = {
        MTN: ["MTN", "MTNMOBILEMONEY"],
        TELECEL: ["TELECEL", "TELECELCASH"],
        AIRTELTIGO: ["AIRTELTIGO", "AIRTELTIGOMONEY"]
      };

      const selectedBank = (
        Array.isArray(banks) ? banks : []
      ).find(bank => {
        const bankName = normalizeNetworkName(bank.name);

        return (
          bank.active !== false &&
          networkAliases[provider].some(alias =>
            bankName.includes(alias)
          )
        );
      });

      if (!selectedBank) {
        throw new Error(
          "Paystack does not currently list this mobile-money network as active."
        );
      }

      // Create the agent's mobile-money recipient.
      const recipient = await paystackRequest(
        "/transferrecipient",
        "POST",
        {
          type: "mobile_money",
          name: agent.full_name,
          account_number: phone,
          bank_code: String(selectedBank.code),
          currency: "GHS"
        }
      );

      if (!recipient?.recipient_code) {
        throw new Error(
          "Paystack did not return a mobile-money recipient code."
        );
      }

      // A transfer request is now being attempted.
      // If the network times out, keep it pending to avoid
      // accidentally sending the same money a second time.
      transferAttempted = true;

      const transferResponse = await fetch(
        "https://api.paystack.co/transfer",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            source: "balance",
            amount: Math.round(amount * 100),
            recipient: recipient.recipient_code,
            reference: transferReference,
            reason: `Kielmen agent withdrawal ${withdrawalId}`
          })
        }
      );

      const transferResult = await transferResponse
        .json()
        .catch(() => ({}));

      // A definite Paystack rejection means no transfer was accepted.
      if (!transferResponse.ok || transferResult.status !== true) {
        const reason =
          transferResult.message ||
          `Paystack rejected the transfer (${transferResponse.status}).`;

        await pool.query(
          `
            UPDATE agent_withdrawals
            SET status = 'failed',
                failure_reason = $1,
                updated_at = NOW()
            WHERE id = $2
              AND status = 'pending'
          `,
          [reason, withdrawalId]
        );

        return res.status(502).json({
          success: false,
          message:
            `Withdrawal failed: ${reason} Your earnings have been released back to your available balance.`,
          withdrawal: {
            id: withdrawalId,
            status: "failed",
            amount
          }
        });
      }

      const transferData = transferResult.data || {};

      await pool.query(
        `
          UPDATE agent_withdrawals
          SET transfer_code = $1,
              updated_at = NOW()
          WHERE id = $2
            AND status = 'pending'
        `,
        [
          transferData.transfer_code || null,
          withdrawalId
        ]
      );

      return res.status(202).json({
        success: true,
        message:
          "Your withdrawal has been sent to Paystack and is awaiting final confirmation. Check your withdrawal history for the result.",
        withdrawal: {
          id: withdrawalId,
          amount,
          phone,
          provider,
          status: "pending",
          reference: transferReference,
          transferCode: transferData.transfer_code || null
        }
      });

    } catch (error) {
      console.error(
        "Agent automatic withdrawal:",
        withdrawalId,
        error.message
      );

      if (withdrawalId) {
        if (transferAttempted) {
          // The request may have reached Paystack even if the
          // connection timed out. Do not release or retry it here.
          await pool.query(
            `
              UPDATE agent_withdrawals
              SET failure_reason = $1,
                  updated_at = NOW()
              WHERE id = $2
                AND status = 'pending'
            `,
            [
              "Transfer outcome not yet confirmed. Check Paystack and withdrawal history before retrying.",
              withdrawalId
            ]
          ).catch(updateError => {
            console.error(
              "Could not update uncertain withdrawal:",
              updateError.message
            );
          });

          return res.status(202).json({
            success: true,
            message:
              "Paystack's response could not be confirmed. Your withdrawal remains pending. Do not submit it again until its status is checked.",
            withdrawal: {
              id: withdrawalId,
              status: "pending",
              reference: transferReference
            }
          });
        }

        // Recipient creation or network lookup failed before
        // the transfer request was attempted. Safe to release.
        await pool.query(
          `
            UPDATE agent_withdrawals
            SET status = 'failed',
                failure_reason = $1,
                updated_at = NOW()
            WHERE id = $2
              AND status = 'pending'
          `,
          [error.message, withdrawalId]
        ).catch(updateError => {
          console.error(
            "Could not mark withdrawal failed:",
            updateError.message
          );
        });

        return res.status(502).json({
          success: false,
          message:
            `${error.message} Your earnings have been released back to your available balance.`,
          withdrawal: {
            id: withdrawalId,
            status: "failed"
          }
        });
      }

      return res.status(500).json({
        success: false,
        message: "Could not process your withdrawal."
      });

    } finally {
      client.release();
    }
  }
);

// View the logged-in agent's withdrawal history.
app.get(
  "/agents/withdrawals/history",
  requireAgent,
  requireApprovedAgent,
  requireWithdrawalsEnabled,
  async (req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
  id,
  amount,
  phone,
  provider,
  status,
  transfer_reference,
  transfer_code,
  failure_reason,
  created_at,
  updated_at
FROM agent_withdrawals
          WHERE agent_id = $1
          ORDER BY created_at DESC
          LIMIT 100
        `,
        [req.agentId]
      );

      res.json({
        success: true,
        withdrawals: result.rows.map(item => ({
          ...item,
          amount: Number(item.amount)
        }))
      });
    } catch (error) {
      console.error("Withdrawal history:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load withdrawal history."
      });
    }
  }
);

// ============================================================
// 13. OWNER LOGIN AND MANAGEMENT
// ============================================================

app.post("/owner/login", (req, res) => {
  if (!OWNER_SECRET) {
    return res.status(503).json({
      success: false,
      message: "Owner login is not configured."
    });
  }

  if (!safeEqualText(req.body?.password, OWNER_SECRET)) {
    return res.status(401).json({
      success: false,
      message: "Invalid owner password."
    });
  }

  const token = crypto.randomBytes(32).toString("hex");

  ownerSessions.set(token, {
    expiresAt: Date.now() + 8 * 60 * 60 * 1000
  });

  res.json({
    success: true,
    token,
    expiresIn: 28800
  });
});

app.post("/owner/logout", requireOwner, (req, res) => {
  const token = req.headers.authorization.slice(7);

  ownerSessions.delete(token);

  res.json({ success: true });
});

app.get("/owner/agents", requireOwner, async (_req, res) => {
  try {
    const result = await pool.query(
      `
        SELECT
          a.id,
          a.agent_code,
          a.full_name,
          a.business_name,
          a.email,
          a.phone,
          a.status,
          a.created_at,
          COUNT(o.id)::int AS total_orders,

          COALESCE(
            SUM(o.amount) FILTER (WHERE o.status = 'paid'),
            0
          )::numeric(12,2) AS paid_sales

        FROM agents a

        LEFT JOIN orders o
          ON o.agent_id = a.id

        GROUP BY a.id

        ORDER BY a.created_at DESC
      `
    );

    res.json({
      success: true,
      agents: result.rows
    });
  } catch (error) {
    console.error("Owner agents:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not load agents."
    });
  }
});
// ============================================================
// OWNER: SEND SMS ANNOUNCEMENT TO ALL APPROVED AGENTS
// ============================================================

app.post(
  "/owner/agents/announcement",
  requireOwner,
  async (req, res) => {
    try {
      const message = String(
        req.body?.message || ""
      ).trim();

      if (!message || message.length > 1000) {
        return res.status(400).json({
          success: false,
          message: "Enter a message between 1 and 1000 characters."
        });
      }

      const queued = await smsSystem.enqueueAgentAnnouncement(
        pool,
        message
      );

      return res.json({
        success: true,
        message: "Agent announcement has been added to the SMS queue.",
        queued
      });

    } catch (error) {
      console.error(
        "Agent announcement SMS error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not queue the agent announcement."
      });
    }
  }
);

app.patch(
  "/owner/agents/:id/status",
  requireOwner,
  async (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body?.status || "");

    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      !["approved", "rejected", "suspended"].includes(status)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid agent ID or status."
      });
    }

    try {
      const result = await pool.query(
        `
          UPDATE agents
          SET status = $1, updated_at = NOW()
          WHERE id = $2
          RETURNING id, agent_code, full_name, status
        `,
        [status, id]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent not found."
        });
      }

      for (const [token, session] of agentSessions) {
        if (String(session.agentId) === String(id)) {
          agentSessions.delete(token);
        }
      }

      res.json({
        success: true,
        agent: result.rows[0]
      });
    } catch (error) {
      console.error("Agent status:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not update agent."
      });
    }
  }
);

// ============================================================
// OWNER: LIVE AGENT PROFIT AND AVAILABLE WITHDRAWALS
// ============================================================

app.get(
  "/owner/agent-profit-balances",
  requireOwner,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          a.id AS agent_id,
          a.agent_code,
          a.full_name,
          a.business_name,

          COALESCE(p.total_profit, 0) AS total_profit,
          COALESCE(p.transaction_count, 0) AS transaction_count,

          COALESCE(w.total_paid, 0) AS total_paid,
          COALESCE(w.pending_amount, 0) AS pending_amount,

          GREATEST(
            COALESCE(p.total_profit, 0)
            - COALESCE(w.total_paid, 0)
            - COALESCE(w.pending_amount, 0),
            0
          ) AS available_withdrawal,

          COALESCE(r.order_references, '[]'::json)
            AS order_references

        FROM agents a

                LEFT JOIN LATERAL (
          SELECT
            COALESCE(
              SUM(o.amount - o.agent_base_price),
              0
            ) AS total_profit,

            COUNT(*)::int AS transaction_count

          FROM orders o

          WHERE o.agent_id = a.id
            AND LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
            AND o.agent_base_price IS NOT NULL
            AND o.supplier_reference IS NOT NULL
            AND LOWER(TRIM(COALESCE(o.delivery_status, '')))
              IN (
                'processing',
                'delivered',
                'completed',
                'success',
                'successful'
              )
        ) p ON TRUE

        LEFT JOIN LATERAL (
          SELECT
            COALESCE(
              SUM(amount) FILTER (
                WHERE LOWER(TRIM(status)) = 'paid'
              ),
              0
            ) AS total_paid,

            COALESCE(
              SUM(amount) FILTER (
                WHERE LOWER(TRIM(status)) IN ('pending', 'processing', 'approved')
              ),
              0
            ) AS pending_amount

          FROM agent_withdrawals
          WHERE agent_id = a.id
        ) w ON TRUE

        LEFT JOIN LATERAL (
          SELECT
            json_agg(
              json_build_object(
                'reference', recent.reference,
                'profit', recent.profit,
                'created_at', recent.created_at
              )
              ORDER BY recent.created_at DESC
                        ) AS order_references

          FROM (
            SELECT
              reference,
              amount - agent_base_price AS profit,
              created_at

            FROM orders

            WHERE agent_id = a.id
              AND LOWER(TRIM(COALESCE(status, ''))) = 'paid'
              AND agent_base_price IS NOT NULL
              AND supplier_reference IS NOT NULL
              AND LOWER(TRIM(COALESCE(delivery_status, '')))
                IN (
                  'processing',
                  'delivered',
                  'completed',
                  'success',
                  'successful'
                )

            ORDER BY created_at DESC
            LIMIT 10
          ) recent
        ) r ON TRUE

        ORDER BY available_withdrawal DESC, a.id ASC
      `);

      const agents = result.rows.map(agent => ({
        ...agent,

        total_profit: Number(agent.total_profit || 0),

        total_paid: Number(agent.total_paid || 0),

        pending_amount: Number(agent.pending_amount || 0),

        available_withdrawal: Number(
          agent.available_withdrawal || 0
        ),

        transaction_count: Number(
          agent.transaction_count || 0
        ),

        references: agent.order_references || []
      }));

      res.json({
        success: true,
        agents,

        totals: {
          total_profit: agents.reduce(
            (sum, agent) => sum + agent.total_profit,
            0
          ),

          total_paid: agents.reduce(
            (sum, agent) => sum + agent.total_paid,
            0
          ),

          pending_amount: agents.reduce(
            (sum, agent) => sum + agent.pending_amount,
            0
          ),

          available_withdrawal: agents.reduce(
            (sum, agent) => sum + agent.available_withdrawal,
            0
          )
        }
      });

    } catch (error) {
      console.error(
        "Live agent profit balances error:",
        error
      );

      res.status(500).json({
        success: false,
        message: "Could not load agent profit balances."
      });
    }
  }
);


app.get(
  "/owner/withdrawals",
  requireOwner,
  async (_req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
  w.*,
  a.agent_code,
  a.full_name,
  a.business_name
FROM agent_withdrawals w
JOIN agents a ON a.id = w.agent_id
ORDER BY w.created_at DESC
LIMIT 200
        `
      );

      res.json({
        success: true,
        withdrawals: result.rows
      });
    } catch (error) {
      console.error("Owner withdrawals:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load withdrawals."
      });
    }
  }
);

// ============================================================
// OWNER: UPDATE WITHDRAWAL STATUS
// ============================================================

app.patch(
  "/owner/withdrawals/:id/status",
  requireOwner,
  async (req, res) => {
    const id = Number(req.params.id);

    const status = String(req.body?.status || "")
      .trim()
      .toLowerCase();

    const transferConfirmed =
      req.body?.transferConfirmed === true;

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        success: false,
        message: "Invalid withdrawal ID."
      });
    }

    if (!["paid", "rejected"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Status must be paid or rejected."
      });
    }

    if (status === "paid" && !transferConfirmed) {
      return res.status(400).json({
        success: false,
        message: "Confirm that the Mobile Money transfer succeeded."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `
          SELECT id, amount, status, phone
          FROM agent_withdrawals
          WHERE id = $1
          FOR UPDATE
        `,
        [id]
      );

      if (!result.rowCount) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message: "Withdrawal request not found."
        });
      }

      const withdrawal = result.rows[0];

      if (withdrawal.status !== "pending") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message: "Only pending withdrawals can be processed."
        });
      }

      const updated = await client.query(
        `
          UPDATE agent_withdrawals
          SET status = $1,
              updated_at = NOW()
          WHERE id = $2
          RETURNING id, amount, status, updated_at
        `,
        [status, id]
      );

      await client.query("COMMIT");

let smsQueued = false;

if (status === "paid") {
  try {
    const queued = await smsSystem.enqueueWithdrawalPaid(
      pool,
      {
        id: withdrawal.id,
        ownerPhone: "0533878548"
      }
    );

    smsQueued = queued > 0;

    console.log(
      "Withdrawal confirmation SMS queued:",
      withdrawal.id,
      "Messages:",
      queued
    );

  } catch (smsError) {
    console.error(
      "Withdrawal confirmation SMS error:",
      smsError.message
    );
  }
}

      return res.json({
        success: true,
        message:
          status === "paid"
            ? "Withdrawal marked as paid."
            : "Withdrawal rejected.",
        smsQueued,
        withdrawal: {
          ...updated.rows[0],
          amount: Number(updated.rows[0].amount)
        }
      });

    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});

      console.error(
        "Owner update withdrawal:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not update withdrawal status."
      });

    } finally {
      client.release();
    }
  }
);

// ============================================================
// KIELMEN OWNER: MANUAL PAYSTACK MOBILE MONEY TRANSFER
// This endpoint is for the business owner only.
// It does not use agent balances or agent withdrawals.
// ============================================================

app.get(
  "/owner/manual-momo-networks",
  requireOwner,
  async (_req, res) => {
    try {
      const banks = await paystackRequest(
        "/bank?currency=GHS&type=mobile_money"
      );

      const networks = (Array.isArray(banks) ? banks : [])
        .filter(bank => bank.active !== false)
        .map(bank => ({
          name: String(bank.name || ""),
          code: String(bank.code || "")
        }))
        .filter(bank => bank.name && bank.code);

      return res.json({
        success: true,
        networks
      });
    } catch (error) {
      console.error("Kielmen MoMo networks:", error.message);

      return res.status(502).json({
        success: false,
        message: error.message || "Could not load Paystack networks."
      });
    }
  }
);

app.post(
  "/owner/manual-momo-transfer",
  requireOwner,
  async (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const phone = normalizePhone(req.body?.phone);
      const bankCode = String(req.body?.bankCode || "").trim();
      const amount = Number(req.body?.amount);

      if (!name || name.length > 120) {
        return res.status(400).json({
          success: false,
          message: "Enter the recipient's name."
        });
      }

      if (!validGhanaPhone(phone)) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid Ghana mobile number."
        });
      }

      if (
        !Number.isFinite(amount) ||
        amount < 1 ||
        amount > 100000 ||
        Math.round(amount * 100) !== amount * 100
      ) {
        return res.status(400).json({
          success: false,
          message: "Amount must be between GH₵1 and GH₵100,000, with up to 2 decimal places."
        });
      }

      if (!bankCode) {
        return res.status(400).json({
          success: false,
          message: "Select a mobile money network."
        });
      }

      // Verify the selected network against Paystack's live list.
      const banks = await paystackRequest(
        "/bank?currency=GHS&type=mobile_money"
      );

      const selectedBank = (Array.isArray(banks) ? banks : [])
        .find(bank =>
          String(bank.code || "") === bankCode &&
          bank.active !== false
        );

      if (!selectedBank) {
        return res.status(400).json({
          success: false,
          message: "That mobile money network is not currently available on Paystack."
        });
      }

      // Create the recipient using Paystack's mobile_money recipient type.
      const recipient = await paystackRequest(
        "/transferrecipient",
        "POST",
        {
          type: "mobile_money",
          name,
          account_number: phone,
          bank_code: bankCode,
          currency: "GHS"
        }
      );

      if (!recipient?.recipient_code) {
        throw new Error("Paystack did not return a recipient code.");
      }

      // Each transfer receives a unique reference.
      const reference = crypto.randomUUID();

      // Amount is sent to Paystack in pesewas.
      const transfer = await paystackRequest(
        "/transfer",
        "POST",
        {
          source: "balance",
          amount: Math.round(amount * 100),
          recipient: recipient.recipient_code,
          reference,
          reason: "KIELMEN owner manual mobile money transfer"
        }
      );

      return res.json({
        success: true,
        message: transfer.status || "Transfer submitted to Paystack.",
        reference,
        transferStatus: transfer.status || "pending",
        transferCode: transfer.transfer_code || null,
        amount,
        recipientName: name,
        recipientPhone: phone,
        network: selectedBank.name
      });

    } catch (error) {
      console.error(
        "KIELMEN owner manual transfer:",
        error.message
      );

      return res.status(502).json({
        success: false,
        message: error.message || "Paystack transfer could not be initiated."
      });
    }
  }
);

// ============================================================
// OWNER WEBSITE SETTINGS API
// ============================================================

const DEFAULT_WEBSITE_SETTINGS = {
  whatsappLink: "",
  contactNumber: "0533878548",
  announcement: "",
  announcementEnabled: false,

  colours: {
    primary: "#d4a017",
    background: "#030712",
    accent: "#16a34a",
    text: "#ffffff"
  },

  networkAvailability: {
  MTN: true,
  MTN_MASHUP: true,
  TELECEL: true,
  AIRTELTIGO: true
  }
};

function formatWebsiteSettings(row) {
  return {
    whatsappLink: row.whatsapp_link,
    contactNumber: row.contact_number,
    announcement: row.announcement,
    announcementEnabled: row.announcement_enabled,
    colours: row.colours,
    networkAvailability: row.network_availability,
    updatedAt: row.updated_at
  };
}

// PUBLIC API: The customer website and agent stores read this.
app.get("/website-settings", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT *
      FROM website_settings
      WHERE id = 1
    `);

    if (!result.rowCount) {
      return res.json({
        success: true,
        settings: DEFAULT_WEBSITE_SETTINGS
      });
    }

    return res.json({
      success: true,
      settings: formatWebsiteSettings(result.rows[0])
    });
  } catch (error) {
    console.error("Public website settings:", error.message);

    return res.status(500).json({
      success: false,
      message: "Could not load website settings."
    });
  }
});

// OWNER API: Load settings in the authenticated dashboard.
app.get(
  "/owner/website-settings",
  requireOwner,
  async (_req, res) => {
    try {
      const result = await pool.query(`
        SELECT *
        FROM website_settings
        WHERE id = 1
      `);

      if (!result.rowCount) {
        return res.status(500).json({
          success: false,
          message: "Website settings have not been initialized."
        });
      }

      return res.json({
        success: true,
        settings: formatWebsiteSettings(result.rows[0])
      });
    } catch (error) {
      console.error("Owner website settings:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load website settings."
      });
    }
  }
);

// OWNER API: Save website settings.
app.put(
  "/owner/website-settings",
  requireOwner,
  async (req, res) => {
    try {
      const body = req.body || {};

      const whatsappLink = String(
        body.whatsappLink ?? ""
      ).trim();

      const contactNumber = String(
        body.contactNumber ?? ""
      ).trim();

      const announcement = String(
        body.announcement ?? ""
      ).trim();

      const announcementEnabled =
        body.announcementEnabled === true;

      const suppliedColours = body.colours || {};

      const suppliedAvailability =
        body.networkAvailability || {};

      const colours = {
        primary: String(
          suppliedColours.primary || "#d4a017"
        ),

        background: String(
          suppliedColours.background || "#030712"
        ),

        accent: String(
          suppliedColours.accent || "#16a34a"
        ),

        text: String(
          suppliedColours.text || "#ffffff"
        )
      };

      const networkAvailability = {
  MTN: suppliedAvailability.MTN,
  MTN_MASHUP: suppliedAvailability.MTN_MASHUP,
  TELECEL: suppliedAvailability.TELECEL,
  AIRTELTIGO: suppliedAvailability.AIRTELTIGO
};

      if (
        whatsappLink.length > 500 ||
        (
          whatsappLink &&
          !/^https:\/\/(chat\.whatsapp\.com|whatsapp\.com|wa\.me)\//i
            .test(whatsappLink)
        )
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid WhatsApp link."
        });
      }

      if (
        !contactNumber ||
        contactNumber.length > 30
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid contact number."
        });
      }

      if (announcement.length > 1000) {
        return res.status(400).json({
          success: false,
          message:
            "Your announcement cannot exceed 1000 characters."
        });
      }

      const validColour = value =>
        /^#[0-9a-fA-F]{6}$/.test(value);

      if (!Object.values(colours).every(validColour)) {
        return res.status(400).json({
          success: false,
          message: "Use valid six-digit hexadecimal colours."
        });
      }

      if (
  typeof networkAvailability.MTN !== "boolean" ||
  typeof networkAvailability.MTN_MASHUP !== "boolean" ||
  typeof networkAvailability.TELECEL !== "boolean" ||
  typeof networkAvailability.AIRTELTIGO !== "boolean"
) {
  return res.status(400).json({
    success: false,
    message:
      "Choose Available or Unavailable for all four networks."
  });
      }

      const result = await pool.query(
        `
          INSERT INTO website_settings (
            id,
            whatsapp_link,
            contact_number,
            announcement,
            announcement_enabled,
            colours,
            network_availability,
            updated_at
          )
          VALUES (1, $1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW())

          ON CONFLICT (id)
          DO UPDATE SET
            whatsapp_link = EXCLUDED.whatsapp_link,
            contact_number = EXCLUDED.contact_number,
            announcement = EXCLUDED.announcement,
            announcement_enabled = EXCLUDED.announcement_enabled,
            colours = EXCLUDED.colours,
            network_availability = EXCLUDED.network_availability,
            updated_at = NOW()

          RETURNING *
        `,
        [
          whatsappLink,
          contactNumber,
          announcement,
          announcementEnabled,
          JSON.stringify(colours),
          JSON.stringify(networkAvailability)
        ]
      );

      return res.json({
        success: true,
        message: "Website settings saved successfully.",
        settings: formatWebsiteSettings(result.rows[0])
      });
    } catch (error) {
      console.error("Save website settings:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not save website settings."
      });
    }
  }
);




/* =========================================
   STORE APPEARANCE API
========================================= */

// OWNER: LOAD STORE APPEARANCE
app.get(
  "/owner/store-appearance",
  requireOwner,
  async (_req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          christmas_enabled,
          music_enabled
        FROM store_appearance
        WHERE id = 1
      `);

      const row = result.rows[0];

      return res.json({
        success: true,
        settings: {
          christmasEnabled: row.christmas_enabled,
          musicEnabled: row.music_enabled
        }
      });

    } catch (error) {
      console.error("Load store appearance:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load store appearance."
      });
    }
  }
);

// OWNER: SAVE STORE APPEARANCE
app.put(
  "/owner/store-appearance",
  requireOwner,
  async (req, res) => {
    try {
      const body = req.body || {};

      const christmasEnabled =
        body.christmasEnabled === true;

      const musicEnabled =
        body.musicEnabled === true;

      const imageData = body.imageData || null;
      const musicData = body.musicData || null;

      const imageType = body.imageType || null;
      const musicType = body.musicType || null;

      function decodeFile(data, type, allowedTypes) {
        if (!data) return null;

        if (
          typeof data !== "string" ||
          !allowedTypes.includes(type) ||
          data.length > 6 * 1024 * 1024
        ) {
          throw new Error("Invalid or oversized uploaded file.");
        }

        const prefix = `data:${type};base64,`;

        if (!data.startsWith(prefix)) {
          throw new Error("Invalid uploaded file format.");
        }

        return Buffer.from(data.slice(prefix.length), "base64");
      }

      const imageBuffer = decodeFile(
        imageData,
        imageType,
        ["image/jpeg", "image/png", "image/webp"]
      );

      const musicBuffer = decodeFile(
        musicData,
        musicType,
        ["audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg"]
      );

      await pool.query(
        `
          UPDATE store_appearance
          SET
            christmas_enabled = $1,
            music_enabled = $2,
            image_data = CASE
              WHEN $3::boolean THEN $4::bytea
              ELSE image_data
            END,
            image_type = CASE
              WHEN $3::boolean THEN $5
              ELSE image_type
            END,
            music_data = CASE
              WHEN $6::boolean THEN $7::bytea
              ELSE music_data
            END,
            music_type = CASE
              WHEN $6::boolean THEN $8
              ELSE music_type
            END,
            updated_at = NOW()
          WHERE id = 1
        `,
        [
          christmasEnabled,
          musicEnabled,
          !!imageBuffer,
          imageBuffer,
          imageType,
          !!musicBuffer,
          musicBuffer,
          musicType
        ]
      );

      return res.json({
        success: true,
        message: "Store appearance saved successfully."
      });

    } catch (error) {
      console.error("Save store appearance:", error.message);

      return res.status(400).json({
        success: false,
        message: error.message || "Could not save store appearance."
      });
    }
  }
);

// PUBLIC: GET STORE APPEARANCE MEDIA
app.get(
  "/store-appearance",
  async (_req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          christmas_enabled,
          music_enabled,
          image_data,
          image_type,
          music_data,
          music_type
        FROM store_appearance
        WHERE id = 1
      `);

      const row = result.rows[0];

      return res.json({
        success: true,
        settings: {
          christmasEnabled: row.christmas_enabled,
          musicEnabled: row.music_enabled,
          image: row.image_data
            ? `data:${row.image_type};base64,${row.image_data.toString("base64")}`
            : null,
          music: row.music_data
            ? `data:${row.music_type};base64,${row.music_data.toString("base64")}`
            : null
        }
      });

    } catch (error) {
      console.error("Public store appearance:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not load store appearance."
      });
    }
  }
);
// ============================================================
// NEW OWNER DASHBOARD ROUTES
// ============================================================

// 1. GET /owner/stats

// 2. GET /owner/orders

// 3. GET /owner/agents/:id/details

// ============================================================
// NEW OWNER DASHBOARD ROUTES
// Place immediately before Section 14
// ============================================================


// ======================================================
// OWNER DASHBOARD: BUSINESS STATISTICS
// ======================================================

app.get("/owner/stats", requireOwner, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        COUNT(*)::int AS "totalOrders",

        COALESCE(
          SUM(amount) FILTER (
            WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
          ),
          0
        ) AS "totalSales",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
        )::int AS "paidOrders",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(delivery_status, '')))
            IN ('delivered', 'completed', 'success', 'successful')
        )::int AS "successfulDeliveries",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
            AND LOWER(TRIM(COALESCE(delivery_status, '')))
              IN ('not_started', 'pending', 'processing', '')
        )::int AS "pendingOrders",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(delivery_status, '')))
            IN ('failed', 'rejected', 'cancelled', 'canceled')
        )::int AS "failedOrders",

        COALESCE(
          SUM(amount) FILTER (
            WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
              AND created_at >=
                (date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
                  AT TIME ZONE 'Africa/Accra')
          ),
          0
        ) AS "todaySales",

        COUNT(*) FILTER (
          WHERE created_at >=
            (date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
              AT TIME ZONE 'Africa/Accra')
        )::int AS "todayOrders",

        COALESCE(
          SUM(
            CASE
              WHEN LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                AND agent_id IS NOT NULL
                AND agent_base_price IS NOT NULL
                AND supplier_reference IS NOT NULL
                AND LOWER(TRIM(COALESCE(delivery_status, '')))
                  IN (
                    'processing',
                    'delivered',
                    'completed',
                    'success',
                    'successful'
                  )
              THEN amount - agent_base_price
              ELSE 0
            END
          ),
          0
        ) AS "totalAgentProfit",

                -- KIELMEN PROFIT FROM ALL SUCCESSFUL DATA PURCHASES
        COALESCE(
          SUM(
            CASE
              WHEN LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                AND supplier_cost IS NOT NULL
                AND supplier_reference IS NOT NULL
                AND LOWER(TRIM(COALESCE(delivery_status, '')))
                  IN (
                    'processing',
                    'delivered',
                    'completed',
                    'success',
                    'successful'
                  )
              THEN
                CASE
                  WHEN agent_id IS NOT NULL
                    THEN agent_base_price - supplier_cost
                  ELSE amount - supplier_cost
                END
              ELSE 0
            END
          ),
          0
        ) AS "totalKielmenOrderProfit",

        -- KIELMEN PROFIT FROM TODAY'S SUCCESSFUL DATA PURCHASES
        COALESCE(
          SUM(
            CASE
              WHEN LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                AND supplier_cost IS NOT NULL
                AND supplier_reference IS NOT NULL
                AND LOWER(TRIM(COALESCE(delivery_status, '')))
                  IN (
                    'processing',
                    'delivered',
                    'completed',
                    'success',
                    'successful'
                  )
                AND created_at >=
                  (date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
                    AT TIME ZONE 'Africa/Accra')
              THEN
                CASE
                  WHEN agent_id IS NOT NULL
                    THEN agent_base_price - supplier_cost
                  ELSE amount - supplier_cost
                END
              ELSE 0
            END
          ),
          0
        ) AS "todayKielmenOrderProfit"

      FROM orders
    `);
    // KIELMEN PROFIT FROM SUCCESSFUL AGENT WALLET DEPOSIT FEES
    const depositProfitResult = await pool.query(`
      SELECT
        COALESCE(
          SUM(fee_amount),
          0
        ) AS "totalDepositFees",

        COALESCE(
          SUM(fee_amount) FILTER (
            WHERE credited_at >=
              (date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
                AT TIME ZONE 'Africa/Accra')
          ),
          0
        ) AS "todayDepositFees"

      FROM agent_wallet_deposits
      WHERE LOWER(TRIM(COALESCE(status, ''))) = 'successful'
    `);
    const agentResult = await pool.query(`
      SELECT
        COUNT(*)::int AS "registeredAgents",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, ''))) = 'approved'
        )::int AS "activeAgents",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, '')))
            IN ('pending', 'awaiting_approval')
        )::int AS "pendingAgents",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, '')))
            IN ('suspended', 'disabled')
        )::int AS "suspendedAgents",

        COUNT(*) FILTER (
          WHERE LOWER(TRIM(COALESCE(status, ''))) = 'rejected'
        )::int AS "rejectedAgents"

      FROM agents
    `);

    const withdrawalResult = await pool.query(`
      SELECT
        COUNT(*)::int AS "pendingWithdrawals",
        COALESCE(SUM(amount), 0) AS "pendingWithdrawalAmount"
      FROM agent_withdrawals
      WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('pending', 'processing', 'approved')
    `);

        const stats = result.rows[0];
    const depositProfit = depositProfitResult.rows[0];
    const agents = agentResult.rows[0];
    const withdrawals = withdrawalResult.rows[0];

    const totalKielmenProfit =
      Number(stats.totalKielmenOrderProfit) +
      Number(depositProfit.totalDepositFees);

    const todayKielmenProfit =
      Number(stats.todayKielmenOrderProfit) +
      Number(depositProfit.todayDepositFees);

    res.json({
  success: true,

  ...stats,

  // Keep compatibility with the existing dashboard.
  totalRevenue: Number(stats.totalSales),
  totalSales: Number(stats.totalSales),

    // KIELMEN'S ACTUAL BUSINESS PROFIT
  totalProfit: totalKielmenProfit,
  todayProfit: todayKielmenProfit,

  // Keep revenue separate from profit.
  todaySales: Number(stats.todaySales),

  totalOrders: Number(stats.totalOrders),
  paidOrders: Number(stats.paidOrders),
  successfulDeliveries: Number(stats.successfulDeliveries),
  pendingOrders: Number(stats.pendingOrders),
  failedOrders: Number(stats.failedOrders),
  todayOrders: Number(stats.todayOrders),

  agents,

  registeredAgents: Number(agents.registeredAgents),
  activeAgents: Number(agents.activeAgents),
  pendingAgents: Number(agents.pendingAgents),
  suspendedAgents: Number(agents.suspendedAgents),
  rejectedAgents: Number(agents.rejectedAgents),

    pendingWithdrawals:
    Number(withdrawals.pendingWithdrawals),
  pendingWithdrawalAmount:
    Number(withdrawals.pendingWithdrawalAmount)
  });

  } catch (error) {
    console.error("Owner stats error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Could not load owner statistics."
    });
  }
});

// 2. OWNER ORDER LIST

app.get("/owner/orders", requireOwner, async (req, res) => {
  try {
    const status = String(req.query.status || "")
      .trim()
      .toLowerCase();

    const deliveryStatus = String(
      req.query.delivery_status || ""
    ).trim().toLowerCase();

    const search = String(req.query.search || "")
      .trim()
      .slice(0, 100);

    const limitValue = Number(req.query.limit || 100);

    const limit = Number.isInteger(limitValue)
      ? Math.max(1, Math.min(limitValue, 500))
      : 100;

    const result = await pool.query(`
      SELECT
        o.id,
        o.reference,
        o.phone,
        o.network,
        o.bundle,
        o.amount,
        o.status,
        o.delivery_status,
        o.supplier_reference,
        o.agent_id,
        o.agent_base_price,
        o.created_at,
        o.delivered_at,
        a.agent_code,
        a.business_name AS agent_business_name,

        CASE
  WHEN LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
    AND LOWER(TRIM(COALESCE(o.delivery_status, '')))
      IN ('processing', 'delivered', 'completed', 'success', 'successful')
    AND o.agent_base_price IS NOT NULL
    AND o.supplier_reference IS NOT NULL
  THEN GREATEST(o.amount - o.agent_base_price, 0)
  ELSE 0
END AS estimated_agent_margin

      FROM orders o

      LEFT JOIN agents a
        ON a.id = o.agent_id

      WHERE
        ($1 = '' OR LOWER(o.status) = $1)
        AND
        ($2 = '' OR LOWER(o.delivery_status) = $2)
        AND
        (
          $3 = ''
          OR o.reference ILIKE '%' || $3 || '%'
          OR o.phone ILIKE '%' || $3 || '%'
          OR COALESCE(a.business_name, '') ILIKE '%' || $3 || '%'
          OR COALESCE(a.agent_code, '') ILIKE '%' || $3 || '%'
        )

      ORDER BY o.created_at DESC
      LIMIT $4
    `, [status, deliveryStatus, search, limit]);

    res.json({
      success: true,

      orders: result.rows.map(order => ({
        ...order,
        amount: Number(order.amount),
        agent_base_price:
          order.agent_base_price === null
            ? null
            : Number(order.agent_base_price),
        estimated_agent_margin:
          Number(order.estimated_agent_margin)
      }))
    });

  } catch (error) {
    console.error("Owner order list:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not load customer orders."
    });
  }
});


// 3. DETAILS FOR ONE AGENT

app.get(
  "/owner/agents/:id/details",
  requireOwner,
  async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        success: false,
        message: "Invalid agent ID."
      });
    }

    try {
      const agentResult = await pool.query(`
        SELECT
          id,
          agent_code,
          full_name,
          business_name,
          email,
          phone,
          status,
          store_description,
          created_at
        FROM agents
        WHERE id = $1
      `, [id]);

      if (!agentResult.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent not found."
        });
      }

      const statsResult = await pool.query(`
        SELECT
          COUNT(*)::int AS total_orders,

          COUNT(*) FILTER (
            WHERE LOWER(status) = 'paid'
          )::int AS paid_orders,

          COUNT(*) FILTER (
            WHERE LOWER(delivery_status) = 'delivered'
          )::int AS delivered_orders,

          COALESCE(
            SUM(amount) FILTER (
              WHERE LOWER(status) = 'paid'
            ), 0
          )::numeric(12,2) AS total_sales,

          COALESCE(
            SUM(GREATEST(amount - agent_base_price, 0))
              FILTER (
                WHERE LOWER(status) = 'paid'
                  AND LOWER(delivery_status) = 'delivered'
                  AND agent_base_price IS NOT NULL
              ), 0
          )::numeric(12,2) AS estimated_profit

        FROM orders
        WHERE agent_id = $1
      `, [id]);

      const ordersResult = await pool.query(`
        SELECT
          reference,
          phone,
          network,
          bundle,
          amount,
          agent_base_price,
          status,
          delivery_status,
          created_at,
          delivered_at
        FROM orders
        WHERE agent_id = $1
        ORDER BY created_at DESC
        LIMIT 100
      `, [id]);

      const withdrawalsResult = await pool.query(`
        SELECT
          id,
          amount,
          phone,
          provider,
          status,
          created_at,
          updated_at
        FROM agent_withdrawals
        WHERE agent_id = $1
        ORDER BY created_at DESC
        LIMIT 100
      `, [id]);

      const stats = statsResult.rows[0];

      res.json({
        success: true,

        agent: agentResult.rows[0],

        stats: {
          totalOrders: Number(stats.total_orders),
          paidOrders: Number(stats.paid_orders),
          deliveredOrders: Number(stats.delivered_orders),
          totalSales: Number(stats.total_sales),
          totalProfit: Number(stats.estimated_profit),
          estimatedProfit: Number(stats.estimated_profit)
        },

        orders: ordersResult.rows.map(order => ({
          ...order,
          amount: Number(order.amount),
          agent_base_price:
            order.agent_base_price === null
              ? null
              : Number(order.agent_base_price)
        })),

        withdrawals: withdrawalsResult.rows.map(item => ({
          ...item,
          amount: Number(item.amount)
        }))
      });

    } catch (error) {
      console.error("Owner agent details:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load agent details."
      });
    }
  }
);


// ============================================================
// END NEW OWNER DASHBOARD ROUTES
// ============================================================
// ============================================================
// OWNER: SAFELY RETRY A FAILED, ALREADY-PAID ORDER
// ============================================================

app.post(
  "/owner/orders/:reference/retry-delivery",
  requireOwner,
  async (req, res) => {
    const reference = String(
      req.params.reference || ""
    ).trim();

    if (!reference || reference.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid order reference."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `
          SELECT
            reference,
            phone,
            network,
            bundle,
            amount,
            status,
            delivery_status,
            supplier_reference,
            supplier_response
          FROM orders
          WHERE reference = $1
          FOR UPDATE
        `,
        [reference]
      );

      if (!result.rowCount) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      const order = result.rows[0];

      if (order.status !== "paid") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "This order is not confirmed as paid. No retry was started."
        });
      }

      if (
        ["delivered", "completed", "success", "successful"]
          .includes(String(order.delivery_status).toLowerCase())
      ) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "This order is already marked delivered. No new purchase was started."
        });
      }

      if (order.supplier_reference) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "A DataMart supplier reference already exists. Check its status before attempting another purchase.",
          supplier_reference: order.supplier_reference
        });
      }

      const savedResponse =
        order.supplier_response &&
        typeof order.supplier_response === "object"
          ? order.supplier_response
          : {};

      const errorMessage = String(
        savedResponse.message || ""
      ).toLowerCase();

      // Only automatically retry a clearly recorded insufficient-
      // balance failure. Other errors may have an uncertain outcome.
      const looksLikeInsufficientBalance =
        /insufficient|low balance|insufficient balance|wallet balance/
          .test(errorMessage);

      if (!looksLikeInsufficientBalance) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "The saved failure does not clearly establish that DataMart rejected the purchase for insufficient balance. Check DataMart before retrying to avoid duplicate delivery."
        });
      }

      // Claim this failed order so concurrent owner requests cannot
      // start simultaneous purchases.
      const claim = await client.query(
        `
          UPDATE orders
          SET delivery_status = 'processing',
              updated_at = NOW()
          WHERE reference = $1
            AND status = 'paid'
            AND delivery_status = 'failed'
            AND supplier_reference IS NULL
          RETURNING
            reference,
            phone,
            network,
            bundle,
            amount
        `,
        [reference]
      );

      if (!claim.rowCount) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          success: false,
          message:
            "The order has changed or another request has claimed it. Refresh the order status."
        });
      }

      await client.query("COMMIT");

      // The original order reference is retained, so the same
      // idempotency key is generated by purchaseDataFromSupplier.
      const purchase = await purchaseDataFromSupplier(
        claim.rows[0]
      );

      await pool.query(
        `
          UPDATE orders
          SET supplier_reference = $1,
              supplier_response = $2::jsonb,
              delivery_status = 'processing',
              updated_at = NOW()
          WHERE reference = $3
            AND status = 'paid'
        `,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          reference
        ]
      );

      return res.json({
        success: true,
        paid: true,
        reference,
        delivery_status: "processing",
        supplier_reference: purchase.supplierReference,
        message:
          "DataMart accepted the retry. Check the supplier order status for delivery confirmation."
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});

      console.error(
        "Owner delivery retry:",
        reference,
        error.message
      );

      // Preserve the failure message without changing the payment
      // status or creating a new customer payment.
      await pool.query(
        `
          UPDATE orders
          SET delivery_status = 'failed',
              supplier_response = $1::jsonb,
              updated_at = NOW()
          WHERE reference = $2
            AND status = 'paid'
            AND delivery_status = 'processing'
            AND supplier_reference IS NULL
        `,
        [
          JSON.stringify({
            message: error.message
          }),
          reference
        ]
      ).catch(updateError => {
        console.error(
          "Could not save retry failure:",
          updateError.message
        );
      });

      return res.status(502).json({
        success: false,
        paid: true,
        reference,
        delivery_status: "failed",
        message:
          "The retry did not complete successfully. The customer must not pay again. Check DataMart before attempting another retry."
      });
    } finally {
      client.release();
    }
  }
);

// ============================================================
// OWNER: RE-TRIGGER A CONFIRMED DATAMART-CANCELLED ORDER
// ============================================================

app.post(
  "/owner/orders/:reference/retrigger-cancelled",
  requireOwner,
  async (req, res) => {
    const reference = String(
      req.params.reference || ""
    ).trim();

    if (!reference || reference.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid order reference."
      });
    }

    if (req.body?.confirmWalletRefund !== true) {
      return res.status(400).json({
        success: false,
        message:
          "Confirm that the DataMart refund has returned to your wallet."
      });
    }

    let attemptId = null;

    try {
      // 1. Load the original customer order.
      const existing = await pool.query(
        `
          SELECT
            reference,
            phone,
            network,
            bundle,
            amount,
            status,
            delivery_status,
            supplier_reference
          FROM orders
          WHERE reference = $1
        `,
        [reference]
      );

      if (!existing.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      const order = existing.rows[0];

      if (order.status !== "paid") {
        return res.status(409).json({
          success: false,
          message: "This customer order is not paid."
        });
      }

      if (!order.supplier_reference) {
        return res.status(409).json({
          success: false,
          message:
            "The original DataMart reference is missing."
        });
      }

      // 2. Verify the original supplier order.
      const supplier = await refreshSupplierOrderStatus(
        order.supplier_reference
      );

      const supplierData = supplier.raw?.data || {};

      const originalSupplierStatus = String(
        supplierData.orderStatus ||
        supplierData.delivery_status ||
        supplierData.status ||
        supplier.raw?.orderStatus ||
        supplier.raw?.delivery_status ||
        supplier.raw?.status ||
        ""
      ).trim().toLowerCase();

      if (
        !["cancelled", "canceled"].includes(
          originalSupplierStatus
        )
      ) {
        return res.status(409).json({
          success: false,
          supplier_status: originalSupplierStatus,
          message:
            "DataMart has not confirmed cancellation. No new purchase was made."
        });
      }

      // 3. Lock the order and create a unique recovery attempt.
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        const locked = await client.query(
          `
            SELECT
              reference,
              phone,
              network,
              bundle,
              amount,
              status,
              delivery_status,
              supplier_reference
            FROM orders
            WHERE reference = $1
            FOR UPDATE
          `,
          [reference]
        );

        if (!locked.rowCount) {
          await client.query("ROLLBACK");

          return res.status(404).json({
            success: false,
            message: "Order not found."
          });
        }

        const current = locked.rows[0];

        if (
          current.status !== "paid" ||
          current.supplier_reference !==
            order.supplier_reference
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "The order changed. Refresh and check again."
          });
        }

        if (
          ["delivered", "completed", "success", "successful"]
            .includes(
              String(current.delivery_status).toLowerCase()
            )
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message: "This order is already delivered."
          });
        }

        const activeAttempt = await client.query(
          `
            SELECT id
            FROM order_recovery_attempts
            WHERE order_reference = $1
              AND attempt_status IN (
                'submitting',
                'unknown'
              )
            LIMIT 1
          `,
          [reference]
        );

        if (activeAttempt.rowCount) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "A previous attempt has an uncertain result. Check DataMart before trying again."
          });
        }

        const attemptNumberResult = await client.query(
          `
            SELECT COALESCE(MAX(attempt_number), 0) + 1
              AS next_attempt
            FROM order_recovery_attempts
            WHERE order_reference = $1
          `,
          [reference]
        );

        const attemptNumber = Number(
          attemptNumberResult.rows[0].next_attempt
        );

        const idempotencyKey =
          `kielmen-cancel-recovery-${reference}-` +
          `${attemptNumber}-${crypto.randomUUID()}`;

        const inserted = await client.query(
          `
            INSERT INTO order_recovery_attempts (
              order_reference,
              attempt_number,
              old_supplier_reference,
              idempotency_key,
              attempt_status
            )
            VALUES ($1, $2, $3, $4, 'submitting')
            RETURNING id
          `,
          [
            reference,
            attemptNumber,
            current.supplier_reference,
            idempotencyKey
          ]
        );

        attemptId = inserted.rows[0].id;

        await client.query("COMMIT");

        order.recoveryIdempotencyKey =
          idempotencyKey;

      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      // 4. Purchase again using the DataMart wallet.
      // The customer is NOT charged again.
      const purchase = await purchaseDataFromSupplier(
        order,
        order.recoveryIdempotencyKey
      );

      // 5. Detect manual processing or verification.
      const newSupplierData = purchase.raw?.data || {};
      const apiResponse = newSupplierData.apiResponse || {};

      const processingMethod = String(
        newSupplierData.processingMethod ||
        purchase.raw?.processingMethod ||
        apiResponse.processingMethod ||
        ""
      ).trim().toLowerCase();

      const supplierMessage = String(
        apiResponse.message ||
        newSupplierData.message ||
        purchase.raw?.message ||
        ""
      ).trim().toLowerCase();

      const responseText = JSON.stringify(
        purchase.raw
      ).toLowerCase();

      const isOnHold =
        processingMethod === "manual" ||
        supplierMessage.includes("manual processing") ||
        supplierMessage.includes("stored for manual processing") ||
        supplierMessage.includes("verifying") ||
        supplierMessage.includes("on hold") ||
        responseText.includes("beneficiary not allowed") ||
        responseText.includes("stored for manual processing");

      const newDeliveryStatus = isOnHold
        ? "on_hold"
        : "processing";

      // 6. Save the new supplier reference on the SAME order.
      await pool.query(
        `
          UPDATE orders
          SET
            supplier_reference = $1,
            supplier_response = $2::jsonb,
            delivery_status = $3,
            delivered_at = NULL,
            updated_at = NOW()
          WHERE reference = $4
            AND status = 'paid'
        `,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          newDeliveryStatus,
          reference
        ]
      );

      // 7. Save recovery history.
      await pool.query(
        `
          UPDATE order_recovery_attempts
          SET
            new_supplier_reference = $1,
            attempt_status = 'accepted',
            response = $2::jsonb,
            updated_at = NOW()
          WHERE id = $3
        `,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          attemptId
        ]
      );

      return res.json({
        success: true,
        paid: true,
        reference,
        delivery_status: newDeliveryStatus,
        supplier_reference: purchase.supplierReference,
        message: isOnHold
          ? "DataMart accepted the new purchase. Order is On Hold for verification."
          : "DataMart accepted the new purchase. Order is now Processing."
      });

    } catch (error) {
      console.error(
        "Cancelled order recovery error:",
        reference,
        error.message
      );

      if (attemptId !== null) {
        await pool.query(
          `
            UPDATE order_recovery_attempts
            SET
              attempt_status = 'unknown',
              response = $1::jsonb,
              updated_at = NOW()
            WHERE id = $2
          `,
          [
            JSON.stringify({
              message: error.message
            }),
            attemptId
          ]
        ).catch(updateError => {
          console.error(
            "Could not save cancelled recovery attempt:",
            updateError.message
          );
        });
      }

      return res.status(502).json({
        success: false,
        paid: true,
        reference,
        message:
          "The new purchase result could not be confirmed. Do not retry blindly. Check DataMart first."
      });
    }
  }
);


// ============================================================
// OWNER: RECOVER A CONFIRMED DATAMART-REFUNDED ORDER
// ============================================================

app.post(
  "/owner/orders/:reference/recover-refunded",
  requireOwner,
  async (req, res) => {
    const reference = String(
      req.params.reference || ""
    ).trim();

    if (!reference || reference.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid order reference."
      });
    }

    let attemptId = null;

    try {
      // 1. Load the original customer order.
      const existing = await pool.query(
        `
          SELECT
            reference,
            phone,
            network,
            bundle,
            amount,
            status,
            delivery_status,
            supplier_reference
          FROM orders
          WHERE reference = $1
        `,
        [reference]
      );

      if (!existing.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      const order = existing.rows[0];

      if (order.status !== "paid") {
        return res.status(409).json({
          success: false,
          message:
            "This order is not confirmed as paid."
        });
      }

      if (!order.supplier_reference) {
        return res.status(409).json({
          success: false,
          message:
            "This order has no original DataMart reference."
        });
      }

      // 2. Confirm the original supplier order is refunded.
      const supplier = await refreshSupplierOrderStatus(
        order.supplier_reference
      );

      if (supplier.status !== "refunded") {
        return res.status(409).json({
          success: false,
          supplier_status: supplier.status,
          message:
            "DataMart has not confirmed a refund for this order. No new purchase was made."
        });
      }

      // 3. Lock the original order and prevent duplicate recovery.
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        const locked = await client.query(
          `
            SELECT
              reference,
              phone,
              network,
              bundle,
              amount,
              status,
              delivery_status,
              supplier_reference
            FROM orders
            WHERE reference = $1
            FOR UPDATE
          `,
          [reference]
        );

        if (!locked.rowCount) {
          await client.query("ROLLBACK");

          return res.status(404).json({
            success: false,
            message: "Order not found."
          });
        }

        const current = locked.rows[0];

        if (
          current.status !== "paid" ||
          current.supplier_reference !==
            order.supplier_reference
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "The order changed while recovery was being checked. Refresh and check again."
          });
        }

        if (
          ["delivered", "completed", "success", "successful"]
            .includes(
              String(current.delivery_status).toLowerCase()
            )
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "This order is already delivered."
          });
        }

        // An uncertain previous request must be checked manually.
        const activeAttempt = await client.query(
          `
            SELECT id
            FROM order_recovery_attempts
            WHERE order_reference = $1
              AND attempt_status IN (
                'submitting',
                'unknown'
              )
            LIMIT 1
          `,
          [reference]
        );

        if (activeAttempt.rowCount) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "A previous recovery attempt has an uncertain result. Check DataMart before trying again."
          });
        }

        const attemptNumberResult = await client.query(
          `
            SELECT COALESCE(MAX(attempt_number), 0) + 1
              AS next_attempt
            FROM order_recovery_attempts
            WHERE order_reference = $1
          `,
          [reference]
        );

        const attemptNumber = Number(
          attemptNumberResult.rows[0].next_attempt
        );

        const idempotencyKey =
          `kielmen-recovery-${reference}-` +
          `${attemptNumber}-${crypto.randomUUID()}`;

        const inserted = await client.query(
          `
            INSERT INTO order_recovery_attempts (
              order_reference,
              attempt_number,
              old_supplier_reference,
              idempotency_key,
              attempt_status
            )
            VALUES ($1, $2, $3, $4, 'submitting')
            RETURNING id
          `,
          [
            reference,
            attemptNumber,
            current.supplier_reference,
            idempotencyKey
          ]
        );

        attemptId = inserted.rows[0].id;

        await client.query(
          `
            UPDATE orders
            SET delivery_status = 'refunded',
                supplier_response = $1::jsonb,
                updated_at = NOW()
            WHERE reference = $2
              AND status = 'paid'
          `,
          [
            JSON.stringify(supplier.raw),
            reference
          ]
        );

        await client.query("COMMIT");

        // Save the key for this attempt only.
        order.recoveryIdempotencyKey =
          idempotencyKey;

        order.recoveryAttemptId = attemptId;

      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      // 4. Submit a new purchase using the DataMart wallet.
      const purchase = await purchaseDataFromSupplier(
        order,
        order.recoveryIdempotencyKey
      );

      // Detect DataMart manual processing / verification.
      const supplierData = purchase.raw?.data || {};
      const apiResponse = supplierData.apiResponse || {};

      const processingMethod = String(
        supplierData.processingMethod ||
        purchase.raw?.processingMethod ||
        apiResponse.processingMethod ||
        ""
      ).trim().toLowerCase();

      const supplierMessage = String(
        apiResponse.message ||
        supplierData.message ||
        purchase.raw?.message ||
        ""
      ).trim().toLowerCase();

      const responseText = JSON.stringify(
        purchase.raw
      ).toLowerCase();

      const isOnHold =
        processingMethod === "manual" ||
        supplierMessage.includes("manual processing") ||
        supplierMessage.includes("stored for manual processing") ||
        supplierMessage.includes("verifying") ||
        supplierMessage.includes("on hold") ||
        responseText.includes("beneficiary not allowed") ||
        responseText.includes("stored for manual processing");

      const newDeliveryStatus = isOnHold
        ? "on_hold"
        : "processing";

      // 5. Save the new supplier reference on the SAME order.
      await pool.query(
        `
          UPDATE orders
          SET
            supplier_reference = $1,
            supplier_response = $2::jsonb,
            delivery_status = $3,
            delivered_at = NULL,
            updated_at = NOW()
          WHERE reference = $4
            AND status = 'paid'
        `,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          newDeliveryStatus,
          reference
        ]
      );

      await pool.query(
        `
          UPDATE order_recovery_attempts
          SET
            new_supplier_reference = $1,
            attempt_status = 'accepted',
            response = $2::jsonb,
            updated_at = NOW()
          WHERE id = $3
        `,
        [
          purchase.supplierReference,
          JSON.stringify(purchase.raw),
          attemptId
        ]
      );

      return res.json({
        success: true,
        paid: true,
        reference,
        delivery_status: newDeliveryStatus,
        supplier_reference: purchase.supplierReference,
        message: isOnHold
          ? "DataMart accepted the recovery. The order is On Hold for verification."
          : "DataMart accepted the recovery. The original order is now Processing."
      });

    } catch (error) {
      console.error(
        "Refund recovery error:",
        reference,
        error.message
      );

      // Keep the order marked Refunded.
      // An uncertain request must not be purchased again blindly.
      if (attemptId !== null) {
        await pool.query(
          `
            UPDATE order_recovery_attempts
            SET
              attempt_status = 'unknown',
              response = $1::jsonb,
              updated_at = NOW()
            WHERE id = $2
          `,
          [
            JSON.stringify({
              message: error.message
            }),
            attemptId
          ]
        ).catch(updateError => {
          console.error(
            "Could not save recovery attempt:",
            updateError.message
          );
        });
      }

      return res.status(502).json({
        success: false,
        paid: true,
        reference,
        delivery_status: "refunded",
        message:
          "The recovery result could not be confirmed. The customer must not pay again. Check DataMart before attempting another recovery."
      });
    }
  }
);
// ======================================================
// OWNER: GET ALL PAID REFUNDED ORDERS ELIGIBLE FOR REVIEW
// ======================================================

app.get(
  "/owner/orders/refunded-recovery-candidates",
  requireOwner,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          reference,
          phone,
          network,
          bundle,
          supplier_reference,
          delivery_status
        FROM orders
        WHERE status = 'paid'
          AND delivery_status = 'refunded'
          AND supplier_reference IS NOT NULL
          AND TRIM(supplier_reference) <> ''
        ORDER BY updated_at ASC
      `);

      return res.json({
        success: true,
        count: result.rowCount,
        orders: result.rows
      });

    } catch (error) {
      console.error(
        "Refund recovery candidates:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message:
          "Could not load refunded orders."
      });
    }
  }
);



 // ======================================================
 // OWNER DASHBOARD: RETRY ALL PAID FAILED ORDERS
 // ======================================================

app.post(
  "/owner/orders/retry-all",
  requireOwner,
  async (req, res) => {
    const client = await pool.connect();

    const results = {
      attempted: 0,
      accepted: 0,
      failed: 0,
      skipped: 0,
      details: []
    };

    try {
      await client.query("BEGIN");

      // Get EVERY paid failed order.
      // Do not filter by phone number or error message.
      const candidates = await client.query(`
        SELECT
          reference,
          phone,
          network,
          bundle,
          amount
        FROM orders
        WHERE status = 'paid'
          AND delivery_status = 'failed'
          AND supplier_reference IS NULL
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
      `);

      const claimedOrders = [];

      // Claim every eligible order independently.
      for (const order of candidates.rows) {
        const claim = await client.query(
          `
            UPDATE orders
            SET delivery_status = 'processing',
                updated_at = NOW()
            WHERE reference = $1
              AND status = 'paid'
              AND delivery_status = 'failed'
              AND supplier_reference IS NULL
            RETURNING
              reference,
              phone,
              network,
              bundle,
              amount
          `,
          [order.reference]
        );

        if (claim.rowCount > 0) {
          claimedOrders.push(claim.rows[0]);
        } else {
          results.skipped++;

          results.details.push({
            reference: order.reference,
            result: "skipped",
            reason: "Order already claimed or changed."
          });
        }
      }

      await client.query("COMMIT");

      // Process every claimed order separately.
      // Orders with the same phone number are not combined.
      for (const order of claimedOrders) {
        results.attempted++;

        try {
          const purchase = await purchaseDataFromSupplier(
            order
          );

          await pool.query(
            `
              UPDATE orders
              SET supplier_reference = $1,
                  supplier_response = $2::jsonb,
                  delivery_status = 'processing',
                  updated_at = NOW()
              WHERE reference = $3
                AND status = 'paid'
            `,
            [
              purchase.supplierReference,
              JSON.stringify(purchase.raw),
              order.reference
            ]
          );

          results.accepted++;

          results.details.push({
            reference: order.reference,
            phone: order.phone,
            result: "accepted",
            supplier_reference: purchase.supplierReference
          });

        } catch (error) {
          console.error(
            "Retry All delivery error:",
            order.reference,
            error.message
          );

          // Payment remains PAID.
          // Delivery returns to FAILED for another retry.
          await pool.query(
            `
              UPDATE orders
              SET delivery_status = 'failed',
                  supplier_response = $1::jsonb,
                  updated_at = NOW()
              WHERE reference = $2
                AND status = 'paid'
                AND delivery_status = 'processing'
                AND supplier_reference IS NULL
            `,
            [
              JSON.stringify({
                message: error.message
              }),
              order.reference
            ]
          ).catch(updateError => {
            console.error(
              "Could not save failed order:",
              order.reference,
              updateError.message
            );
          });

          results.failed++;

          results.details.push({
            reference: order.reference,
            phone: order.phone,
            result: "failed",
            reason: error.message
          });
        }
      }

      return res.json({
        success: true,
        message: "Retry All processing has finished.",
        summary: results
      });

    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});

      console.error(
        "Owner Retry All error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Retry All could not be completed.",
        error: error.message,
        summary: results
      });

    } finally {
      client.release();
    }
  }
);

// ======================================================
// OWNER: DAILY PROFIT REPORT
// ======================================================

app.get("/owner/profit-report", requireOwner, async (req, res) => {
  try {
    const date = String(req.query.date || "").trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        message: "A valid date is required."
      });
    }

    const orders = await pool.query(`
      SELECT
        COUNT(*) FILTER (
          WHERE agent_id IS NOT NULL
        )::int AS agent_order_count,

        COUNT(*) FILTER (
          WHERE agent_id IS NULL
        )::int AS public_order_count,

        COUNT(*) FILTER (
          WHERE supplier_cost IS NULL
        )::int AS missing_supplier_cost_count,

        COALESCE(SUM(
          CASE
            WHEN agent_id IS NOT NULL
             AND supplier_cost IS NOT NULL
            THEN agent_base_price - supplier_cost
            ELSE 0
          END
        ), 0) AS agent_profit,

        COALESCE(SUM(
          CASE
            WHEN agent_id IS NULL
             AND supplier_cost IS NOT NULL
            THEN amount - supplier_cost
            ELSE 0
          END
        ), 0) AS public_profit

      FROM orders
      WHERE (created_at AT TIME ZONE 'Africa/Accra')::date = $1::date
        AND LOWER(TRIM(COALESCE(status, ''))) = 'paid'
        AND supplier_reference IS NOT NULL
        AND LOWER(TRIM(COALESCE(delivery_status, '')))
          IN ('processing', 'delivered', 'completed',
              'success', 'successful')
    `, [date]);

    const deposits = await pool.query(`
      SELECT
        COUNT(*)::int AS deposit_count,
        COALESCE(SUM(fee_amount), 0) AS deposit_fees
      FROM agent_wallet_deposits
      WHERE (credited_at AT TIME ZONE 'Africa/Accra')::date = $1::date
        AND LOWER(TRIM(COALESCE(status, ''))) = 'successful'
    `, [date]);

    const report = orders.rows[0];
    const deposit = deposits.rows[0];

    const agentProfit = Number(report.agent_profit);
    const publicProfit = Number(report.public_profit);
    const depositFees = Number(deposit.deposit_fees);

    res.json({
      success: true,
      date,
      agent_profit: agentProfit,
      public_profit: publicProfit,
      deposit_fees: depositFees,
      total_profit: agentProfit + publicProfit + depositFees,
      agent_order_count: report.agent_order_count,
      public_order_count: report.public_order_count,
      missing_supplier_cost_count:
        report.missing_supplier_cost_count,
      deposit_count: deposit.deposit_count
    });

  } catch (error) {
    console.error("Owner profit report error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load profit report."
    });
  }
});

// ======================================================
// OWNER: DAILY AGENT PROFIT LEADERBOARD
// ======================================================

app.get(
  "/owner/daily-agent-profit-rankings",
  requireOwner,
  async (req, res) => {
    try {
      const date = String(req.query.date || "").trim();

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({
          success: false,
          message: "A valid date is required."
        });
      }

      const result = await pool.query(
        `
          SELECT
            a.id,
            a.full_name,
            a.business_name,
            a.agent_code,

            COUNT(o.id)::int AS order_count,

            COALESCE(
              SUM(o.amount - o.agent_base_price),
              0
            ) AS profit

          FROM agents a

          INNER JOIN orders o
            ON o.agent_id = a.id

          WHERE
            (o.created_at AT TIME ZONE 'Africa/Accra')::date = $1::date

            AND LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'

            AND o.agent_base_price IS NOT NULL

            AND o.supplier_reference IS NOT NULL

            AND LOWER(TRIM(COALESCE(o.delivery_status, '')))
              IN (
                'processing',
                'delivered',
                'completed',
                'success',
                'successful'
              )

          GROUP BY
            a.id,
            a.full_name,
            a.business_name,
            a.agent_code

          ORDER BY
            profit DESC,
            order_count DESC

          LIMIT 50
        `,
        [date]
      );

      return res.json({
        success: true,
        date,
        rankings: result.rows
      });

    } catch (error) {
      console.error(
        "Daily agent profit leaderboard error:",
        error
      );

      return res.status(500).json({
        success: false,
        message: "Could not load daily agent profit rankings."
      });
    }
  }
);


// ======================================================
// OWNER: DAILY PROFIT HISTORY — LAST 30 DAYS
// ======================================================

app.get(
  "/owner/profit-history",
  requireOwner,
  async (req, res) => {
    try {
      const result = await pool.query(`
        WITH daily_orders AS (
          SELECT
            (created_at AT TIME ZONE 'Africa/Accra')::date
              AS report_date,

            COALESCE(
              SUM(
                CASE
                  WHEN agent_id IS NOT NULL
                   AND supplier_cost IS NOT NULL
                  THEN agent_base_price - supplier_cost
                  ELSE 0
                END
              ),
              0
            ) AS agent_profit,

            COALESCE(
              SUM(
                CASE
                  WHEN agent_id IS NULL
                   AND supplier_cost IS NOT NULL
                  THEN amount - supplier_cost
                  ELSE 0
                END
              ),
              0
            ) AS public_profit

          FROM orders

          WHERE
  LOWER(TRIM(COALESCE(status, ''))) = 'paid'

            AND supplier_reference IS NOT NULL

            AND LOWER(TRIM(COALESCE(delivery_status, '')))
              IN (
                'processing',
                'delivered',
                'completed',
                'success',
                'successful'
              )

          GROUP BY report_date
        ),

        daily_deposits AS (
          SELECT
            (credited_at AT TIME ZONE 'Africa/Accra')::date
              AS report_date,

            COUNT(*)::int AS deposit_count,

            COALESCE(SUM(fee_amount), 0) AS deposit_fees

          FROM agent_wallet_deposits

          WHERE
  credited_at IS NOT NULL
  AND LOWER(TRIM(COALESCE(status, ''))) = 'successful'

          GROUP BY report_date
        )

        SELECT
          COALESCE(o.report_date, d.report_date) AS report_date,

          COALESCE(o.agent_profit, 0) AS agent_profit,

          COALESCE(o.public_profit, 0) AS public_profit,

          COALESCE(d.deposit_fees, 0) AS deposit_fees,

          (
            COALESCE(o.agent_profit, 0) +
            COALESCE(o.public_profit, 0) +
            COALESCE(d.deposit_fees, 0)
          ) AS total_profit,

          COALESCE(d.deposit_count, 0)::int AS deposit_count

        FROM daily_orders o

        FULL OUTER JOIN daily_deposits d
          ON d.report_date = o.report_date

        ORDER BY report_date DESC
      `);

      return res.json({
        success: true,
        history: result.rows
      });

    } catch (error) {
      console.error(
        "Owner profit history error:",
        error
      );

      return res.status(500).json({
        success: false,
        message: "Could not load profit history."
      });
    }
  }
);


// ======================================================
// OWNER DASHBOARD: TOP AGENTS RANKINGS
// ======================================================
// ======================================================
// OWNER DASHBOARD: TOP AGENTS RANKINGS
// ======================================================


app.get("/owner/agents/rankings", requireOwner, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        a.id,
        a.agent_code,
        a.full_name,
        a.business_name,
        a.status,

        COUNT(o.id)::int AS total_orders,

        COUNT(o.id) FILTER (
          WHERE LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
        )::int AS paid_orders,

        COALESCE(
          SUM(o.amount) FILTER (
            WHERE LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
          ),
          0
        ) AS paid_sales,

        COALESCE(
          SUM(
            CASE
              WHEN LOWER(TRIM(COALESCE(o.status, ''))) = 'paid'
               AND o.agent_base_price IS NOT NULL
               AND o.supplier_reference IS NOT NULL
               AND LOWER(TRIM(COALESCE(o.delivery_status, '')))
                   IN (
                     'processing',
                     'delivered',
                     'completed',
                     'success',
                     'successful'
                   )
              THEN o.amount - o.agent_base_price
              ELSE 0
            END
          ),
          0
        ) AS estimated_agent_margin

      FROM agents a

      LEFT JOIN orders o
        ON o.agent_id = a.id

      GROUP BY
        a.id,
        a.agent_code,
        a.full_name,
        a.business_name,
        a.status

      ORDER BY
  paid_sales DESC,
  estimated_agent_margin DESC,
  total_orders DESC

      LIMIT 20
    `);

    res.json({
  success: true,
  rankings: result.rows.map(agent => ({
    ...agent,
    total_orders: Number(agent.total_orders),
    paid_orders: Number(agent.paid_orders),
    paid_sales: Number(agent.paid_sales),
    estimated_agent_margin: Number(agent.estimated_agent_margin)
  }))
});

  } catch (error) {
    console.error("Owner agent rankings error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load agent rankings."
    });
  }
});

// ============================================================
// AGENT PASSWORD RESET — PUBLIC AND OWNER ROUTES
// Insert before Section 14
// ============================================================

const RESET_SUPPORT_PHONE = "0533878548";

function hashResetCode(code) {
  return crypto
    .createHash("sha256")
    .update(String(code))
    .digest("hex");
}

// ------------------------------------------------------------
// AGENT: REQUEST PASSWORD RESET
// POST /agents/password-reset/request
// ------------------------------------------------------------

app.post(
  "/agents/password-reset/request",
  async (req, res) => {
    try {
      const email = String(req.body?.email || "")
        .trim()
        .toLowerCase();

      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        email.length > 255
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid registered email address."
        });
      }

      const agentResult = await pool.query(
        `
          SELECT id
          FROM agents
          WHERE email = $1
            AND status = 'approved'
          LIMIT 1
        `,
        [email]
      );

      // Use a generic response so the endpoint does not disclose
      // whether an email belongs to a registered account.
      if (!agentResult.rowCount) {
        return res.json({
          success: true,
          message:
            "If the account is eligible, your request will be reviewed. Contact 0533878548 for assistance."
        });
      }

      const agentId = agentResult.rows[0].id;

      const existing = await pool.query(
        `
          SELECT id, status
          FROM agent_password_resets
          WHERE agent_id = $1
            AND status IN ('pending', 'approved')
            AND (
              status = 'pending'
              OR (
                status = 'approved'
                AND code_expires_at > NOW()
              )
            )
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [agentId]
      );

      if (existing.rowCount) {
        return res.json({
          success: true,
          message:
            "Your password-reset request is already being processed. Contact 0533878548 for assistance."
        });
      }

      await pool.query(
        `
          INSERT INTO agent_password_resets (
            agent_id,
            status
          )
          VALUES ($1, 'pending')
        `,
        [agentId]
      );

      return res.json({
        success: true,
        message:
          "Your request has been submitted. Wait for owner approval. Contact 0533878548 for assistance."
      });
    } catch (error) {
      console.error(
        "Password reset request:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not submit your request. Please try again."
      });
    }
  }
);

// ------------------------------------------------------------
// AGENT: CHECK RESET STATUS
// GET /agents/password-reset/status?email=...
// ------------------------------------------------------------

app.get(
  "/agents/password-reset/status",
  async (req, res) => {
    try {
      const email = String(req.query.email || "")
        .trim()
        .toLowerCase();

      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        email.length > 255
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid email address."
        });
      }

      const result = await pool.query(
        `
          SELECT
            r.status,
            r.created_at,
            r.code_expires_at,
            r.used_at
          FROM agent_password_resets r
          JOIN agents a ON a.id = r.agent_id
          WHERE a.email = $1
          ORDER BY r.created_at DESC
          LIMIT 1
        `,
        [email]
      );

      if (!result.rowCount) {
        return res.json({
          success: true,
          status: "not_requested"
        });
      }

      const reset = result.rows[0];

      let status = reset.status;

      if (
        status === "approved" &&
        (
          !reset.code_expires_at ||
          new Date(reset.code_expires_at).getTime() <= Date.now()
        )
      ) {
        await pool.query(
          `
            UPDATE agent_password_resets
            SET status = 'expired',
                code_hash = NULL
            WHERE status = 'approved'
              AND code_expires_at <= NOW()
              AND code_expires_at IS NOT NULL
          `
        );

        status = "expired";
      }

      return res.json({
        success: true,
        status,
        supportPhone: RESET_SUPPORT_PHONE
      });
    } catch (error) {
      console.error(
        "Password reset status:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not check your request status."
      });
    }
  }
);

// ------------------------------------------------------------
// OWNER: LIST PASSWORD RESET REQUESTS
// GET /owner/password-reset/requests
// ------------------------------------------------------------

app.get(
  "/owner/password-reset/requests",
  requireOwner,
  async (_req, res) => {
    try {
      const result = await pool.query(
        `
          SELECT
            r.id,
            r.status,
            r.created_at,
            r.reviewed_at,
            r.code_expires_at,
            r.used_at,
            a.agent_code,
            a.full_name,
            a.business_name,
            a.email,
            a.phone
          FROM agent_password_resets r
          JOIN agents a ON a.id = r.agent_id
          ORDER BY
            CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END,
            r.created_at DESC
          LIMIT 200
        `
      );

      return res.json({
        success: true,
        requests: result.rows
      });
    } catch (error) {
      console.error(
        "Owner password reset requests:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not load password-reset requests."
      });
    }
  }
);

// ------------------------------------------------------------
// OWNER: APPROVE OR REJECT REQUEST
// PATCH /owner/password-reset/requests/:id
// Body: { "status": "approved" } or { "status": "rejected" }
// ------------------------------------------------------------

app.patch(
  "/owner/password-reset/requests/:id",
  requireOwner,
  async (req, res) => {
    const id = Number(req.params.id);

    const status = String(req.body?.status || "")
      .trim()
      .toLowerCase();

    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      !["approved", "rejected"].includes(status)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid request ID or status."
      });
    }

    try {
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        const result = await client.query(
          `
            SELECT id, status
            FROM agent_password_resets
            WHERE id = $1
            FOR UPDATE
          `,
          [id]
        );

        if (!result.rowCount) {
          await client.query("ROLLBACK");

          return res.status(404).json({
            success: false,
            message: "Password-reset request not found."
          });
        }

        if (result.rows[0].status !== "pending") {
          await client.query("ROLLBACK");

          return res.status(409).json({
            success: false,
            message:
              "Only pending requests can be approved or rejected."
          });
        }

        await client.query(
          `
            UPDATE agent_password_resets
            SET status = $1,
                reviewed_at = NOW(),
                code_hash = NULL,
                code_expires_at = NULL,
                used_at = NULL,
                attempts = 0
            WHERE id = $2
          `,
          [status, id]
        );

        await client.query("COMMIT");

        return res.json({
          success: true,
          message:
            status === "approved"
              ? "Request approved. Generate a reset code for the agent."
              : "Password-reset request rejected."
        });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error(
        "Review password reset:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not update the request."
      });
    }
  }
);

// ------------------------------------------------------------
// OWNER: GENERATE A RESET CODE
// POST /owner/password-reset/requests/:id/code
// ------------------------------------------------------------

app.post(
  "/owner/password-reset/requests/:id/code",
  requireOwner,
  async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        success: false,
        message: "Invalid request ID."
      });
    }

    try {
      const code = crypto
        .randomInt(100000, 1000000)
        .toString();

      const codeHash = hashResetCode(code);

      const result = await pool.query(
        `
          UPDATE agent_password_resets
          SET code_hash = $1,
              code_expires_at = NOW() + INTERVAL '10 minutes',
              attempts = 0,
              used_at = NULL
          WHERE id = $2
            AND status = 'approved'
            AND used_at IS NULL
          RETURNING id
        `,
        [codeHash, id]
      );

      if (!result.rowCount) {
        return res.status(409).json({
          success: false,
          message:
            "This request is not approved or cannot receive a new code."
        });
      }

      // The code is returned only to the authenticated owner.
      // Give it directly to the agent's registered phone.
      return res.json({
        success: true,
        code,
        expiresInSeconds: 600,
        message:
          "Give this code to the agent's registered phone. It expires in 10 minutes."
      });
    } catch (error) {
      console.error(
        "Generate reset code:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not generate the reset code."
      });
    }
  }
);

// ------------------------------------------------------------
// AGENT: VERIFY CODE AND SET NEW PASSWORD
// POST /agents/password-reset/complete
// Body: { email, code, newPassword }
// ------------------------------------------------------------

app.post(
  "/agents/password-reset/complete",
  async (req, res) => {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();

    const code = String(req.body?.code || "").trim();

    const newPassword = String(
      req.body?.newPassword || ""
    );

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 255 ||
      !/^\d{6}$/.test(code) ||
      newPassword.length < 12 ||
      newPassword.length > 128
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Enter a valid email, six-digit reset code, and a password containing 12–128 characters."
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const result = await client.query(
        `
          SELECT
            r.id AS reset_id,
            r.agent_id,
            r.status,
            r.code_hash,
            r.code_expires_at,
            r.used_at,
            r.attempts,
            a.password_hash
          FROM agent_password_resets r
          JOIN agents a ON a.id = r.agent_id
          WHERE a.email = $1
          ORDER BY r.created_at DESC
          LIMIT 1
          FOR UPDATE OF r
        `,
        [email]
      );

      if (!result.rowCount) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message: "The reset request or code is invalid."
        });
      }

      const reset = result.rows[0];

      if (
        reset.status !== "approved" ||
        reset.used_at ||
        !reset.code_hash ||
        !reset.code_expires_at ||
        new Date(reset.code_expires_at).getTime() <= Date.now()
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "The code is invalid or expired. Contact 0533878548 for assistance."
        });
      }

      if (Number(reset.attempts) >= 5) {
        await client.query(
          `
            UPDATE agent_password_resets
            SET status = 'expired',
                code_hash = NULL
            WHERE id = $1
          `,
          [reset.reset_id]
        );

        await client.query("COMMIT");

        return res.status(429).json({
          success: false,
          message:
            "Too many incorrect attempts. Submit a new reset request."
        });
      }

      if (
        !safeEqualText(
          hashResetCode(code),
          reset.code_hash
        )
      ) {
        await client.query(
          `
            UPDATE agent_password_resets
            SET attempts = attempts + 1
            WHERE id = $1
          `,
          [reset.reset_id]
        );

        await client.query("COMMIT");

        return res.status(400).json({
          success: false,
          message: "The reset code is incorrect."
        });
      }

      if (
        await verifyAgentPassword(
          newPassword,
          reset.password_hash
        )
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message:
            "Your new password must be different from your current password."
        });
      }

      const newHash = await hashAgentPassword(newPassword);

      await client.query(
        `
          UPDATE agents
          SET password_hash = $1,
              updated_at = NOW()
          WHERE id = $2
        `,
        [newHash, reset.agent_id]
      );

      await client.query(
        `
          UPDATE agent_password_resets
          SET status = 'completed',
              code_hash = NULL,
              used_at = NOW()
          WHERE id = $1
        `,
        [reset.reset_id]
      );

      await client.query("COMMIT");

      // Invalidate all sessions for this agent.
      for (const [token, session] of agentSessions) {
        if (
          String(session.agentId) === String(reset.agent_id)
        ) {
          agentSessions.delete(token);
        }
      }

      return res.json({
        success: true,
        message:
          "Password reset successfully. You can now sign in with your new password."
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});

      console.error(
        "Complete password reset:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not reset your password. Please try again."
      });
    } finally {
      client.release();
    }
  }
);
// ============================================================
// 14. BASIC API ROUTES
// ============================================================

app.get("/", (_req, res) => {
  res.json({
    service: "Kielmen 636 Dataplug API",
    status: "online",

    paymentsConfigured: Boolean(
      PAYSTACK_SECRET_KEY &&
      PAYSTACK_CUSTOMER_EMAIL
    ),

    supplierPurchasesEnabled: DATAMART_PURCHASES_ENABLED,

    note:
      "A successful payment is verified server-side. Supplier acceptance is not the same as SIM delivery."
  });
});

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      success: true,
      database: "connected"
    });
  } catch (_error) {
    res.status(503).json({
      success: false,
      database: "unavailable"
    });
  }
});

app.get("/prices", (_req, res) => {
  res.json({
    success: true,
    currency: "GHS",
    prices: PRICES
  });
});

// ============================================================
// 15. INITIALIZE PAYMENT
// ============================================================

app.post("/initialize-payment", async (req, res) => {
  try {
    if (!PAYSTACK_CUSTOMER_EMAIL) {
      return res.status(503).json({
        success: false,
        message:
          "Payments are not fully configured. Please contact support."
      });
    }

    const phone = normalizePhone(req.body?.phone);

const email = String(req.body?.email || "")
  .trim()
  .toLowerCase();

const network = normalizeNetwork(req.body?.network);
const bundle = normalizeBundle(req.body?.bundle);

if (
  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
  email.length > 255
) {
  return res.status(400).json({
    success: false,
    message: "Please enter a valid email address."
  });
}

    if (!validGhanaPhone(phone)) {
      return res.status(400).json({
        success: false,
        message:
          "Enter a valid Ghana phone number, for example 0241234567."
      });
    }

    if (
      !network ||
      !bundle ||
      !Object.prototype.hasOwnProperty.call(
        PRICES[network] || {},
        bundle
      )
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Select a valid network and available data bundle."
      });
    }
    // Enforce the owner's global network availability setting.
const availabilityResult = await pool.query(`
  SELECT network_availability
  FROM website_settings
  WHERE id = 1
`);

const availability =
  availabilityResult.rows[0]?.network_availability || {
    MTN: true,
    MTN_MASHUP: true,
    TELECEL: true,
    AIRTELTIGO: true
  };

if (availability[network] !== true) {
  return res.status(503).json({
    success: false,
    network,
    unavailable: true,
    message:
      `${network} is currently unavailable. Please select another network.`
  });
}

    const agentCode = String(
      req.body?.agentCode ||
      req.body?.agent_code ||
      ""
    ).trim().toUpperCase();

    let agentId = null;
    let agentBasePrice = null;
    let amount = PRICES[network][bundle];

    // If checkout originates from an approved agent store,
    // use that agent's saved selling price.
    if (agentCode) {
      const agentResult = await pool.query(
        "SELECT id,status FROM agents WHERE agent_code = $1",
        [agentCode]
      );

      if (
        !agentResult.rowCount ||
        agentResult.rows[0].status !== "approved"
      ) {
        return res.status(404).json({
          success: false,
          message: "Agent store is not available."
        });
      }

      const priceResult = await pool.query(
        `
          SELECT selling_price
          FROM agent_prices
          WHERE agent_id = $1
            AND network = $2
            AND bundle = $3
        `,
        [
          agentResult.rows[0].id,
          network,
          bundle
        ]
      );

      if (!priceResult.rowCount) {
        return res.status(400).json({
          success: false,
          message:
            "This bundle is not available in this agent store."
        });
      }

      agentId = agentResult.rows[0].id;

      agentBasePrice =
        AGENT_BASE_PRICES[network]?.[bundle] ?? null;

      amount = Number(priceResult.rows[0].selling_price);
    }

    const reference =
      `K636-${Date.now()}-` +
      crypto.randomBytes(5).toString("hex");

    await pool.query(
      `
        INSERT INTO orders (
          reference,
          email,
          phone,
          network,
          bundle,
          amount,
          status,
          delivery_status,
          agent_id,
          agent_base_price
        )
        VALUES (
          $1,$2,$3,$4,$5,$6,
          'pending',
          'not_started',
          $7,$8
        )
      `,
[
  reference,
  email,
  phone,
  network,
  bundle,
  amount,
  agentId,
  agentBasePrice
]
    );

    try {
      const payment = await paystackRequest(
        "/transaction/initialize",
        "POST",
        {
          email: email,
          amount: amountToPesewas(amount),
          currency: "GHS",
          reference,

          callback_url:
  `${FRONTEND_BASE_URL}/success.html?agentCode=${encodeURIComponent(agentCode)}`,

          metadata: {
            order_reference: reference,
            phone,
            network,
            bundle,
            agent_code: agentCode || null
          }
        }
      );

      return res.json({
        success: true,
        reference,
        authorization_url: payment.authorization_url,
        access_code: payment.access_code,
        amount,
        currency: "GHS"
      });
    } catch (error) {
      await pool.query(
        `
          UPDATE orders
          SET status = 'initialization_failed',
              updated_at = NOW()
          WHERE reference = $1
        `,
        [reference]
      );

      throw error;
    }
  } catch (error) {
    console.error("Initialize payment error:", error.message);

    res.status(500).json({
      success: false,
      message:
        "Could not start payment. Please try again or contact support."
    });
  }
});

// ============================================================
// VERIFY PAYMENT — ALSO USED BY THE SUCCESS PAGE
// ============================================================

app.post("/verify-payment", async (req, res) => {
  try {
    const reference = String(
      req.body?.reference || ""
    ).trim();

    if (!reference || reference.length > 100) {
      return res.status(400).json({
        success: false,
        paid: false,
        message: "A valid payment reference is required."
      });
    }

    const result = await processSuccessfulPayment(reference);

    return res.status(200).json(result);
  } catch (error) {
    console.error(
      "Payment verification error:",
      error.message
    );

    return res.status(500).json({
      success: false,
      paid: false,
      message:
        "Payment verification could not finish. Do not pay again; check your order status."
    });
  }
}); 

// ============================================================
// 17. ORDER STATUS
// ============================================================

app.get("/order-status/:reference", async (req, res) => {
try {
const reference = String(
req.params.reference || ""
).trim();

if (!reference || reference.length > 100) {
  return res.status(400).json({
    success: false,
    message: "Invalid order reference."
  });
}

const order = await getOrderByReference(reference);

if (!order) {
  return res.status(404).json({
    success: false,
    message: "Order not found."
  });
}

let supplier_status = null;
let supplier_status_message = null;

// Check only an existing DataMart order.
// NEVER create or purchase another order here.
if (
  order.status === "paid" &&
  order.supplier_reference &&
  DATAMART_API_KEY
) {
  try {
    const supplier = await refreshSupplierOrderStatus(
      order.supplier_reference
    );

    supplier_status = supplier.raw;

    // Update only when DataMart returns a recognised status.
    if (supplier.status) {
      const update = await pool.query(
        `
          UPDATE orders
          SET
            delivery_status = $1,

            delivered_at = CASE
              WHEN $1 = 'delivered'
              THEN COALESCE(delivered_at, NOW())
              ELSE delivered_at
            END,

            supplier_response = $2::jsonb,
            updated_at = NOW()

          WHERE reference = $3
            AND supplier_reference = $4
            AND status = 'paid'

          RETURNING delivery_status
        `,
        [
          supplier.status,
          JSON.stringify(supplier.raw),
          reference,
          order.supplier_reference
        ]
      );

      if (update.rowCount) {
        order.delivery_status =
          update.rows[0].delivery_status;
      }

      console.log(
        "KIELMEN CUSTOMER TRACK STATUS UPDATED:",
        reference,
        "=>",
        supplier.status
      );

    } else {
      supplier_status_message =
        "DataMart returned an unrecognised status. " +
        "The last saved Kielmen status has been preserved.";
    }

  } catch (supplierError) {
    supplier_status_message =
      "Could not refresh DataMart status. " +
      "The last saved Kielmen status has been preserved.";

    console.error(
      "DataMart customer tracking error:",
      supplierError.message
    );
  }
}

return res.json({
  success: true,

  order: {
    reference: order.reference,
    phone: order.phone,
    network: order.network,
    bundle: order.bundle,
    amount: Number(order.amount),
    payment_status: order.status,
    delivery_status: order.delivery_status,
    supplier_reference: order.supplier_reference,
    created_at: order.created_at,
    updated_at: order.updated_at
  },

  ...(supplier_status
    ? { supplier_status }
    : {}),

  ...(supplier_status_message
    ? { supplier_status_message }
    : {})
});

} catch (error) {
console.error(
"Order status error:",
error.message
);

return res.status(500).json({
  success: false,
  message: "Could not check order status right now."
});

}
});

// ============================================================
// KIELMEN AI — SECURE CUSTOMER ORDER STATUS
// ============================================================

app.post("/ai/order-status", async (req, res) => {
  try {
    const reference = String(
      req.body?.reference || ""
    ).trim();

    const phone = normalizePhone(
      req.body?.phone || ""
    );

    if (
      !reference ||
      reference.length > 100 ||
      !validGhanaPhone(phone)
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid order reference and Ghana phone number."
      });
    }

    const order = await getOrderByReference(reference);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "I couldn't find an order with that reference. Please check it and try again."
      });
    }

    // Verify that the supplied phone belongs to this order.
    const orderPhone = normalizePhone(order.phone);

    if (
      !validGhanaPhone(orderPhone) ||
      orderPhone.slice(-9) !== phone.slice(-9)
    ) {
      return res.status(403).json({
        success: false,
        message: "The phone number does not match this order. Please check the number used during purchase."
      });
    }

    let supplierStatusMessage = null;

    // Refresh the existing DataMart order only.
    if (
      order.status === "paid" &&
      order.supplier_reference &&
      DATAMART_API_KEY
    ) {
      try {
        const supplier = await refreshSupplierOrderStatus(
          order.supplier_reference
        );

        if (supplier.status) {
          const update = await pool.query(
            `
              UPDATE orders
              SET
                delivery_status = $1,
                supplier_response = $2::jsonb,
                delivered_at = CASE
                  WHEN $1 = 'delivered'
                  THEN COALESCE(delivered_at, NOW())
                  ELSE delivered_at
                END,
                updated_at = NOW()
              WHERE reference = $3
                AND supplier_reference = $4
                AND status = 'paid'
              RETURNING delivery_status, updated_at
            `,
            [
              supplier.status,
              JSON.stringify(supplier.raw),
              reference,
              order.supplier_reference
            ]
          );

          if (update.rowCount) {
            order.delivery_status =
              update.rows[0].delivery_status;

            order.updated_at =
              update.rows[0].updated_at;
          }
        } else {
          supplierStatusMessage =
            "The supplier did not return a recognised status. The last saved status is being shown.";
        }
      } catch (error) {
        console.error(
          "Kielmen AI DataMart status check:",
          error.message
        );

        supplierStatusMessage =
          "I couldn't refresh the supplier status right now. The last saved status is being shown.";
      }
    }

    return res.json({
      success: true,
      order: {
        reference: order.reference,
        phone: order.phone,
        network: order.network,
        bundle: order.bundle,
        amount: Number(order.amount),
        payment_status: order.status,
        delivery_status: order.delivery_status,
created_at: order.created_at,
updated_at: order.updated_at,
supplier_reference: order.supplier_reference
      },
      supplier_status_message: supplierStatusMessage
    });

  } catch (error) {
    console.error(
      "Kielmen AI order lookup error:",
      error.message
    );

    return res.status(500).json({
      success: false,
      message: "I couldn't check your order right now. Please try again shortly."
    });
  }
});


async function refreshTrackedOrders(orders) {
  const refreshedOrders = [];

  for (const order of orders) {
    // Only refresh paid orders with an existing DataMart reference.
    if (
      order.payment_status !== "paid" ||
      !order.supplier_reference ||
      !DATAMART_API_KEY
    ) {
      refreshedOrders.push(order);
      continue;
    }

    try {
      const supplier = await refreshSupplierOrderStatus(
        order.supplier_reference
      );

      if (supplier.status) {
        const update = await pool.query(
          `
            UPDATE orders
            SET
              delivery_status = $1,
              supplier_response = $2::jsonb,
              delivered_at = CASE
                WHEN $1 = 'delivered'
                THEN COALESCE(delivered_at, NOW())
                ELSE delivered_at
              END,
              updated_at = NOW()
            WHERE reference = $3
              AND supplier_reference = $4
              AND status = 'paid'
            RETURNING delivery_status, updated_at
          `,
          [
            supplier.status,
            JSON.stringify(supplier.raw),
            order.reference,
            order.supplier_reference
          ]
        );

        if (update.rowCount) {
          order.delivery_status =
            update.rows[0].delivery_status;

          order.updated_at =
            update.rows[0].updated_at;
        }
      }
    } catch (error) {
      console.error(
        "Customer tracking DataMart refresh failed:",
        order.reference,
        error.message
      );
    }

    refreshedOrders.push(order);
  }

  return refreshedOrders;
}


// ============================================================
// ============================================================
// 18A. AGENT-SPECIFIC CUSTOMER ORDER TRACKING
// ============================================================

app.get(
  "/agents/store/:code/orders-by-phone/:phone",
  async (req, res) => {
    try {
      const code = String(req.params.code || "")
        .trim()
        .toUpperCase();

      const phone = normalizePhone(req.params.phone);

      if (!validGhanaPhone(phone)) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid Ghana phone number."
        });
      }

      const agentResult = await pool.query(
        `
          SELECT id
          FROM agents
          WHERE agent_code = $1
            AND status = 'approved'
        `,
        [code]
      );

      if (!agentResult.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Agent store not found or not active."
        });
      }

      const result = await pool.query(
        `
          SELECT
            reference,
            phone,
            network,
            bundle,
            amount,
            status AS payment_status,
            delivery_status,
            created_at,
            updated_at
          FROM orders
          WHERE agent_id = $1
            AND RIGHT(
              REGEXP_REPLACE(phone, '[^0-9]', '', 'g'),
              9
            ) = $2
          ORDER BY created_at DESC
          LIMIT 20
        `,
        [
          agentResult.rows[0].id,
          phone.slice(-9)
        ]
      );

      return res.json({
        success: true,
        orders: result.rows.map(order => ({
          ...order,
          amount: Number(order.amount)
        }))
      });
    } catch (error) {
      console.error(
        "Agent customer order lookup:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Could not load orders. Please try again."
      });
    }
  }
);
// 18. LOOK UP ORDERS BY PHONE
// ============================================================

app.get("/orders-by-phone/:phone", async (req, res) => {
  try {
    const phone = normalizePhone(req.params.phone);

    if (!validGhanaPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid phone number."
      });
    }

    const result = await pool.query(
      `
        SELECT
          reference,
          phone,
          network,
          bundle,
          amount,
          status AS payment_status,
          delivery_status,
          created_at,
          updated_at
        FROM orders
        WHERE RIGHT(
          REGEXP_REPLACE(phone, '[^0-9]', '', 'g'),
          9
        ) = $1
        ORDER BY created_at DESC
        LIMIT 20
      `,
      [phone.slice(-9)]
    );

    res.json({
      success: true,

      orders: result.rows.map(order => ({
        ...order,
        amount: Number(order.amount)
      }))
    });
  } catch (error) {
    console.error("Order lookup:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not load orders."
    });
  }
});

// ============================================================
// 19. PAYSTACK WEBHOOK — PAYMENTS AND AGENT WITHDRAWALS
// ============================================================

app.post("/paystack-webhook", async (req, res) => {
  try {
    const signature = req.get("x-paystack-signature");

    if (!signature || !PAYSTACK_SECRET_KEY || !req.rawBody) {
      return res.sendStatus(401);
    }

    // Verify Paystack's HMAC-SHA512 signature.
    const expectedSignature = crypto
      .createHmac("sha512", PAYSTACK_SECRET_KEY)
      .update(req.rawBody)
      .digest("hex");

    if (!safeEqualText(signature, expectedSignature)) {
      console.warn("Rejected invalid Paystack webhook signature.");
      return res.sendStatus(401);
    }

    const event = req.body;
    const eventName = String(event?.event || "");
    const data = event?.data || {};

    // ========================================================
    // AGENT WITHDRAWAL TRANSFER EVENTS
    // ========================================================

    if (
      [
        "transfer.success",
        "transfer.failed",
        "transfer.reversed"
      ].includes(eventName)
    ) {
      const reference = String(data.reference || "").trim();

      if (!reference || reference.length > 100) {
        return res.sendStatus(400);
      }

      let newStatus;
      let failureReason = null;

      if (eventName === "transfer.success") {
        newStatus = "paid";
      } else {
        newStatus = "failed";

        failureReason =
          data.reason ||
          data.message ||
          (
            eventName === "transfer.reversed"
              ? "Paystack reversed this transfer."
              : "Paystack reported that this transfer failed."
          );
      }

      const updateResult = await pool.query(
        `
          UPDATE agent_withdrawals
          SET
            status = $1,
            transfer_code = COALESCE($2, transfer_code),
            failure_reason = $3,
            updated_at = NOW()
          WHERE transfer_reference = $4
            AND (
              status IN ('pending', 'processing')
              OR $1 = 'failed'
            )
          RETURNING
            id,
            agent_id,
            amount,
            status,
            transfer_reference
        `,
        [
          newStatus,
          data.transfer_code || null,
          failureReason,
          reference
        ]
      );

      if (!updateResult.rowCount) {
        console.warn(
          "No matching agent withdrawal for Paystack transfer event:",
          eventName,
          reference
        );
      } else {
        console.log(
          "Agent withdrawal status updated:",
          updateResult.rows[0].id,
          newStatus,
          reference
        );
      }

      return res.sendStatus(200);
    }

    // ========================================================
    // EXISTING CUSTOMER PAYMENT AND WALLET DEPOSIT EVENTS
    // ========================================================

    // Acknowledge unrelated events without processing them.
    if (eventName !== "charge.success") {
      return res.sendStatus(200);
    }

    const reference = String(data.reference || "").trim();

    if (!reference || reference.length > 100) {
      return res.sendStatus(400);
    }

    // Respond promptly to Paystack.
    res.sendStatus(200);

    // First check whether this reference is a wallet deposit.
    try {
      const walletResult =
        await processSuccessfulWalletDeposit(reference);

      if (walletResult) {
        console.log(
          "Agent wallet deposit processed:",
          reference,
          walletResult.credited
        );

        return;
      }

    } catch (error) {
      console.error(
        "Wallet deposit webhook processing failed:",
        reference,
        error.message
      );

      return;
    }

    // If it is not a wallet deposit, process the
    // existing public customer order as before.
    try {
      const result =
        await processSuccessfulPayment(reference);

      console.log(
        "Automatic Paystack processing:",
        reference,
        result.delivery_status,
        result.message
      );

    } catch (error) {
      console.error(
        "Paystack webhook processing failed:",
        reference,
        error.message
      );
    }

  } catch (error) {
    console.error(
      "Paystack webhook error:",
      error.message
    );

    if (!res.headersSent) {
      return res.sendStatus(400);
    }
  }
});

// ============================================================
// 20. ERROR HANDLER
// ============================================================

app.use((error, _req, res, _next) => {
  if (
    error &&
    error.message === "Origin not allowed by CORS"
  ) {
    return res.status(403).json({
      success: false,
      message: "Origin not allowed."
    });
  }

  console.error(
    "Unhandled server error:",
    error && error.message
  );

  return res.status(500).json({
    success: false,
    message: "Unexpected server error."
  });
});
// ============================================================
// 21. SMS CAMPAIGN API — IMPROVED VALIDATION AND DIAGNOSTICS
// ============================================================

function getSailupConfig() {
  return {
    apiKey: process.env.SAILUP_API_KEY || "",
    senderId: process.env.SAILUP_SENDER_ID || "",
    senderApproved:
      String(process.env.SAILUP_SENDER_APPROVED || "")
        .trim()
        .toLowerCase() === "true"
  };
}

async function sailupRequest(path, options = {}) {
  const { apiKey } = getSailupConfig();

  if (!apiKey) {
    throw new Error("SAILUP_API_KEY is not configured in Render.");
  }

  let response;

  try {
    response = await fetch(
      `https://api.sailup.io${path}`,
      {
        ...options,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          ...(options.headers || {})
        },
        signal: AbortSignal.timeout(20000)
      }
    );
  } catch (error) {
    console.error("Sailup connection error:", error.message);

    throw new Error(
      "Could not connect to Sailup. Check the backend logs and Sailup service status."
    );
  }

  const rawText = await response.text();

  let data = {};

  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = {
      message: rawText.slice(0, 500)
    };
  }

  if (!response.ok) {
    // Do not log API keys, authorization headers, or SMS contents.
    console.error("Sailup API rejection:", {
      path,
      status: response.status,
      response: data
    });

    const detail = String(
      data.message ||
      data.error ||
      data.detail ||
      ""
    ).trim();

    const safeDetail = detail
      ? ` Sailup response: ${detail.slice(0, 300)}`
      : "";

    const error = new Error(
      `Sailup returned HTTP ${response.status}.${safeDetail}`
    );

    error.status = response.status;
    error.upstreamResponse = data;

    throw error;
  }

  return {
    status: response.status,
    data
  };
}

// Estimate SMS segments using GSM-7 or Unicode rules.
function countSmsSegments(message) {
  const gsmBasic =
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ" +
    " !\"#$%&'()*+,-./0123456789:;<=>?¡" +
    "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿" +
    "abcdefghijklmnopqrstuvwxyzäöñüà";

  const gsmExtension = "^{}\\[~]|€";

  let gsmUnits = 0;
  let isGsm = true;

  for (const char of message) {
    if (gsmBasic.includes(char)) {
      gsmUnits += 1;
    } else if (gsmExtension.includes(char)) {
      gsmUnits += 2;
    } else {
      isGsm = false;
      break;
    }
  }

  if (isGsm) {
    return gsmUnits <= 160
      ? 1
      : Math.ceil(gsmUnits / 153);
  }

  // Unicode SMS: one segment supports 70 UTF-16 code units;
  // concatenated messages typically support 67 per segment.
  const unicodeUnits = message.length;

  return unicodeUnits <= 70
    ? 1
    : Math.ceil(unicodeUnits / 67);
}

function normalizeSailupRecipients(input) {
  if (!Array.isArray(input)) {
    throw new Error("Recipients must be supplied as an array.");
  }

  if (input.length < 1 || input.length > 2000) {
    throw new Error("Provide between 1 and 2000 recipients per batch.");
  }

  const normalized = input.map(value => {
    let phone = String(value || "")
      .trim()
      .replace(/[\s()-]/g, "");

    if (/^0\d{9}$/.test(phone)) {
      phone = "+233" + phone.slice(1);
    } else if (/^233\d{9}$/.test(phone)) {
      phone = "+" + phone;
    } else if (/^00233\d{9}$/.test(phone)) {
      phone = "+" + phone.slice(2);
    }

    return phone;
  });

  if (normalized.some(phone => !/^\+233\d{9}$/.test(phone))) {
    throw new Error(
      "One or more recipients are invalid. Use Ghanaian numbers such as +233241234567."
    );
  }

  return [...new Set(normalized)];
}
// CALCULATE SMS SEGMENTS BEFORE SAILUP SUBMISSION
function calculateSailupSmsSegments(message) {
  const text = String(message || "");

  const gsmBasic =
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ" +
    " !\"#¤%&'()*+,-./0123456789:;<=>?¡" +
    "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿" +
    "abcdefghijklmnopqrstuvwxyzäöñüà";

  const gsmExtended = "^{}\\[~]|€\f";

  let septets = 0;
  let isGsm = true;

  for (const character of text) {
    if (gsmBasic.includes(character)) {
      septets += 1;
    } else if (gsmExtended.includes(character)) {
      septets += 2;
    } else {
      isGsm = false;
      break;
    }
  }

  if (isGsm) {
    return {
      encoding: "GSM-7",
      segments: septets <= 160
        ? 1
        : Math.ceil(septets / 153)
    };
  }

  return {
    encoding: "Unicode",
    segments: text.length <= 70
      ? 1
      : Math.ceil(text.length / 67)
  };
}
// SEND QUEUED SMS THROUGH SAILUP
async function sendQueuedSmsThroughSailup({ phone, message }) {
  const { senderId, senderApproved } = getSailupConfig();

  if (!senderId) {
    throw new Error(
      "SAILUP_SENDER_ID is not configured."
    );
  }

  if (!senderApproved) {
    throw new Error(
      "Sailup sender ID is not approved."
    );
  }

  if (!message || !String(message).trim()) {
    throw new Error(
      "SMS message cannot be empty."
    );
  }

  const smsInfo = calculateSailupSmsSegments(message);

  if (smsInfo.segments > 12) {
    throw new Error(
      `SMS rejected before Sailup submission. ` +
      `Message contains ${smsInfo.segments} segments. ` +
      `Maximum allowed is 12. ` +
      `Encoding: ${smsInfo.encoding}.`
    );
  }

  const recipients = normalizeSailupRecipients([phone]);

  const { data: result } = await sailupRequest(
    "/v1/sms/",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: senderId,
        to: recipients,
        body: message
      })
    }
  );

  return result;
}


// GET /owner/sms/credits
app.get(
  "/owner/sms/credits",
  requireOwner,
  async (_req, res) => {
    try {
      const { data } = await sailupRequest(
        "/v1/sms/credits/",
        { method: "GET" }
      );

      return res.json({
        success: true,
        balance: data.balance ?? null,
        autoTopup: data.auto_topup ?? null
      });
    } catch (error) {
      console.error("Sailup credits error:", error.message);

      return res.status(error.status ? 502 : 503).json({
        success: false,
        message: error.message
      });
    }
  }
);

// POST /owner/sms/send
app.post(
  "/owner/sms/send",
  requireOwner,
  async (req, res) => {
    try {
      const { senderId, senderApproved } = getSailupConfig();

      if (!senderId) {
        return res.status(503).json({
          success: false,
          message:
            "SAILUP_SENDER_ID is missing from the Render environment."
        });
      }

      if (!senderApproved) {
        return res.status(403).json({
          success: false,
          message:
            "SMS sending requires an approved Sailup sender ID."
        });
      }

      const message =
        typeof req.body?.message === "string"
          ? req.body.message.trim()
          : "";

      if (!message || message.length > 1000) {
        return res.status(400).json({
          success: false,
          message: "Enter a message containing 1 to 1000 characters."
        });
      }

      let recipients;

      try {
        recipients = normalizeSailupRecipients(
          req.body?.recipients
        );
      } catch (error) {
        return res.status(400).json({
          success: false,
          message: error.message
        });
      }

      if (!recipients.length) {
        return res.status(400).json({
          success: false,
          message: "No valid recipients remain after removing duplicates."
        });
      }

      // Check available credits before submitting the SMS.
      const { data: credits } = await sailupRequest(
        "/v1/sms/credits/",
        { method: "GET" }
      );

      const estimatedSegments = countSmsSegments(message);
      const estimatedCredits =
        recipients.length * estimatedSegments;

      const balance = Number(credits.balance);
      const autoTopupEnabled =
        credits.auto_topup?.enabled === true;

      if (
        !Number.isFinite(balance) ||
        (
          balance < estimatedCredits &&
          !autoTopupEnabled
        )
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Insufficient or unavailable Sailup credits. Check your Sailup account before sending.",
          availableCredits: Number.isFinite(balance)
            ? balance
            : null,
          estimatedCredits
        });
      }

      const { data: result } = await sailupRequest(
        "/v1/sms/",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            from: senderId,
            to: recipients,
            body: message
          })
        }
      );

      return res.status(202).json({
        success: true,
        message:
          "Sailup accepted the SMS submission for processing.",
        campaign: result,
        recipientCount: recipients.length,
        estimatedSegments,
        estimatedCredits
      });
    } catch (error) {
      console.error("SMS campaign submission error:", {
        message: error.message,
        status: error.status || null
      });

      return res.status(error.status ? 502 : 503).json({
        success: false,
        message: error.message ||
          "The SMS submission could not be confirmed.",
        outcome:
          error.status
            ? "rejected"
            : "unknown"
      });
    }
  }
);

// ============================================================
// KIELMEN AI — CUSTOMER QUESTION MATCHING ENGINE
// ============================================================

function kielmenAiNormalize(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function kielmenAiTokens(value) {
  const ignored = new Set([
    "a", "an", "the", "is", "are", "was", "were",
    "do", "does", "did", "you", "your", "i", "me",
    "my", "we", "our", "to", "of", "for", "in",
    "on", "at", "and", "or", "but", "please",
    "can", "could", "would", "should", "what",
    "how", "when", "where", "why", "who",
    "hello", "hi", "hey", "kindly"
  ]);

  return kielmenAiNormalize(value)
    .split(" ")
    .filter(word => word.length > 1 && !ignored.has(word));
}

function kielmenAiSimilarity(question, candidate) {
  const queryWords = new Set(kielmenAiTokens(question));
  const candidateWords = new Set(kielmenAiTokens(candidate));

  if (!queryWords.size || !candidateWords.size) {
    return 0;
  }

  let common = 0;

  for (const word of queryWords) {
    if (candidateWords.has(word)) {
      common++;
    }
  }

  const coverage = common / queryWords.size;
  const union = new Set([...queryWords, ...candidateWords]).size;
  const jaccard = common / union;

  return (coverage * 0.7) + (jaccard * 0.3);
}

app.post("/ai/answer", async (req, res) => {
  try {
    const question = String(req.body?.question || "").trim();

    if (!question || question.length > 500) {
      return res.status(400).json({
        success: false,
        message: "Please enter a question of up to 500 characters."
      });
    }

    const normalizedQuestion = kielmenAiNormalize(question);
    // Handle greetings before searching the knowledge database.
if (/^(hi|hello|hey|good morning|good afternoon|good evening|how are you|how are you doing)$/.test(normalizedQuestion)) {
  return res.json({
    success: true,
    matched: true,
    matchType: "greeting",
    category: "greeting",
    answer:
      "Hello! 👋 Welcome to Kielmen 636 Dataplug. " +
      "I'm here to help you with MTN, Telecel and AirtelTigo data bundles, " +
      "WASSCE and BECE checkers, orders, payments and agent services. " +
      "What would you like to know today?"
  });
}

    // FIRST: Check exact question and alternative questions.
    const exactResult = await pool.query(
      `
        SELECT id, question, answer, category
        FROM kielmen_ai_knowledge
        WHERE is_active = TRUE
          AND (
            regexp_replace(
              lower(question),
              '[^a-z0-9]+',
              ' ',
              'g'
            ) = regexp_replace(
              lower($1),
              '[^a-z0-9]+',
              ' ',
              'g'
            )
            OR EXISTS (
              SELECT 1
              FROM unnest(alternate_questions) AS alt
              WHERE regexp_replace(
                lower(alt),
                '[^a-z0-9]+',
                ' ',
                'g'
              ) = regexp_replace(
                lower($1),
                '[^a-z0-9]+',
                ' ',
                'g'
              )
            )
          )
        LIMIT 1
      `,
      [question]
    );

    if (exactResult.rowCount > 0) {
      return res.json({
        success: true,
        matched: true,
        matchType: "exact",
        answer: exactResult.rows[0].answer,
        category: exactResult.rows[0].category
      });
    }

    // SECOND: Search for questions with related wording.
    const searchResult = await pool.query(
      `
        SELECT
          id,
          question,
          answer,
          alternate_questions,
          keywords,
          category,
          ts_rank(
            to_tsvector(
              'english',
              question || ' ' ||
              array_to_string(alternate_questions, ' ') || ' ' ||
              array_to_string(keywords, ' ')
            ),
            plainto_tsquery('english', $1)
          ) AS search_rank
        FROM kielmen_ai_knowledge
        WHERE is_active = TRUE
          AND to_tsvector(
            'english',
            question || ' ' ||
            array_to_string(alternate_questions, ' ') || ' ' ||
            array_to_string(keywords, ' ')
          ) @@ plainto_tsquery('english', $1)
        ORDER BY search_rank DESC
        LIMIT 50
      `,
      [question]
    );

    let bestMatch = null;
    let bestScore = 0;

    for (const item of searchResult.rows) {
      const phrases = [
        item.question,
        ...(item.alternate_questions || []),
        ...(item.keywords || [])
      ];

      let itemScore = 0;

      for (const phrase of phrases) {
        const score = kielmenAiSimilarity(question, phrase);

        if (score > itemScore) {
          itemScore = score;
        }
      }

      if (itemScore > bestScore) {
        bestScore = itemScore;
        bestMatch = item;
      }
    }

    // Only return an answer when the match is reliable enough.
    if (bestMatch && bestScore >= 0.50) {
      return res.json({
        success: true,
        matched: true,
        matchType: "similar",
        answer: bestMatch.answer,
        category: bestMatch.category
      });
    }

    // No reliable answer found.
    return res.json({
      success: true,
      matched: false,
      matchType: "not_found",
      answer:
        "I want to make sure you receive the correct information. " +
        "I don't have a reliable answer to that question yet. " +
        "Please contact Kielmen Support on WhatsApp so we can assist you."
    });

  } catch (error) {
    console.error("Kielmen AI matching error:", error.message);

    return res.status(500).json({
      success: false,
      message: "We couldn't process your question right now. Please try again."
    });
  }
});


// ============================================================
// 22. START SERVER
// ============================================================

async function startServer() {
  if (!DATABASE_URL) {
    console.error("Server cannot start without DATABASE_URL.");
    process.exit(1);
  }

  try {
    
    // ============================================================
    // KIELMEN AI KNOWLEDGE DATABASE
    // ============================================================

    await pool.query(`
      CREATE TABLE IF NOT EXISTS kielmen_ai_knowledge (
        id BIGSERIAL PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        alternate_questions TEXT[] NOT NULL DEFAULT '{}',
        keywords TEXT[] NOT NULL DEFAULT '{}',
        category VARCHAR(100) NOT NULL DEFAULT 'general',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS kielmen_ai_knowledge_active_idx
      ON kielmen_ai_knowledge(is_active)
    `);
    

    
// ============================================================
// KIELMEN AI — STARTER WEBSITE KNOWLEDGE
// ============================================================

const kielmenStarterKnowledge = [
  {
    question: "What is Kielmen 636 Dataplug?",
    answer: "Kielmen 636 Dataplug is an online data and digital services platform at kielmen.com. Customers can purchase MTN, Telecel and AirtelTigo data bundles, as well as WASSCE and BECE checkers.",
    alternatives: [
      "Tell me about Kielmen",
      "What is kielmen.com",
      "What services does Kielmen offer",
      "What does your company do"
    ],
    keywords: ["Kielmen", "website", "company", "services", "dataplug"],
    category: "about"
  },
  {
    question: "Which networks can I buy data for?",
    answer: "You can purchase data bundles for MTN, Telecel and AirtelTigo through Kielmen. Visit kielmen.com, select your preferred network and check the available bundles.",
    alternatives: [
      "Do you sell MTN data",
      "Do you sell Telecel data",
      "Do you sell AirtelTigo data",
      "Which network bundles are available"
    ],
    keywords: ["MTN", "Telecel", "AirtelTigo", "network", "bundles"],
    category: "data"
  },
  {
    question: "How do I buy data on Kielmen?",
    answer: "Visit kielmen.com, select your network, choose an available bundle, enter the recipient's phone number and follow the checkout instructions. Check the phone number and network before confirming payment.",
    alternatives: [
      "How can I buy data",
      "How do I order a bundle",
      "How can I purchase internet data",
      "How do I make an order"
    ],
    keywords: ["buy", "purchase", "order", "data", "bundle", "checkout"],
    category: "ordering"
  },
  {
    question: "Can I buy data for another person?",
    answer: "Yes. You can enter the recipient's phone number during the order process. Please double-check the number and network before completing your purchase.",
    alternatives: [
      "Can I send data to someone",
      "Can I buy data for my friend",
      "Can I buy for another number",
      "Can I gift data"
    ],
    keywords: ["another person", "friend", "recipient", "phone number", "gift"],
    category: "ordering"
  },
  {
    question: "Does Kielmen sell WASSCE and BECE checkers?",
    answer: "Yes. Kielmen offers WASSCE and BECE result checkers. Visit kielmen.com to see the available options and follow the purchase instructions.",
    alternatives: [
      "Do you sell result checkers",
      "Can I buy a WASSCE checker",
      "Can I buy a BECE checker",
      "Do you have examination checkers"
    ],
    keywords: ["WASSCE", "BECE", "checker", "results", "examination"],
    category: "checkers"
  },
  {
    question: "How do I become a Kielmen agent?",
    answer: "Kielmen has an agent service for people interested in selling data bundles. Visit kielmen.com and look for the agent registration or agent login option.",
    alternatives: [
      "How can I become an agent",
      "I want to sell data",
      "How do I register as an agent",
      "How can I join Kielmen as an agent"
    ],
    keywords: ["agent", "register", "registration", "sell", "selling"],
    category: "agents"
  },
  {
    question: "How can I contact Kielmen Support?",
    answer: "You can contact Kielmen Support on WhatsApp at +233533878548. You can also join our WhatsApp channel: https://whatsapp.com/channel/0029Vb9DCHl8aKvAqvYV743S.",
    alternatives: [
      "I need customer support",
      "How do I contact you",
      "What is your WhatsApp number",
      "I want to speak to support",
      "Where can I get help"
    ],
    keywords: ["support", "WhatsApp", "contact", "help", "customer service"],
    category: "support"
  },
  {
    question: "Where can I see Kielmen data prices?",
    answer: "Visit kielmen.com to view the available bundles and current displayed prices. Prices may change, so always check the website before ordering.",
    alternatives: [
      "How much is your data",
      "Where can I check your prices",
      "What are your data prices",
      "Show me your bundles and prices"
    ],
    keywords: ["price", "prices", "cost", "data bundles", "how much"],
    category: "pricing"
  }
];

for (const item of kielmenStarterKnowledge) {
  await pool.query(
    `
      INSERT INTO kielmen_ai_knowledge
        (question, answer, alternate_questions, keywords, category)
      SELECT $1, $2, $3::text[], $4::text[], $5
      WHERE NOT EXISTS (
        SELECT 1
        FROM kielmen_ai_knowledge
        WHERE LOWER(question) = LOWER($1)
      )
    `,
    [
      item.question,
      item.answer,
      item.alternatives,
      item.keywords,
      item.category
    ]
  );
}

console.log("Kielmen starter knowledge loaded.");
    console.log("Kielmen AI knowledge database is ready.");

    await createAgentTables();
await createOrdersTable();
await createPasswordResetTable();
await createWebsiteSettingsTable();
    await createStoreAppearanceTable();

await smsSystem.initSmsTables(pool);

smsSystem.startSmsWorker(
    pool,
    sendQueuedSmsThroughSailup
);

startDataMartStatusWorker();
    // TEMPORARY DIAGNOSTIC: Check why an agent store cannot be found
app.get("/debug-agent-store/:slug", async (req, res) => {
  try {
    const slug = String(req.params.slug || "")
      .trim()
      .toLowerCase();

    const result = await pool.query(
      `SELECT
         agent_code,
         business_name,
         store_slug,
         status
       FROM agents
       WHERE LOWER(COALESCE(store_slug, '')) = $1
          OR LOWER(
               TRIM(
                 REGEXP_REPLACE(
                   COALESCE(business_name, ''),
                   '[^a-zA-Z0-9]+',
                   '-',
                   'g'
                 ),
                 '-'
               )
             ) = $1
       LIMIT 10`,
      [slug]
    );

    return res.json({
      success: true,
      searchedSlug: slug,
      agents: result.rows
    });
  } catch (error) {
    console.error("Agent store diagnostic error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Diagnostic failed. Check Render logs."
    });
  }
});

    app.listen(PORT, () => {
      console.log(
        `Kielmen 636 Dataplug API listening on port ${PORT}`
      );
    });
  } catch (error) {
    console.error(
      "Database initialization failed:",
      error.message
    );

    process.exit(1);
  }
}

process.on("SIGTERM", async () => {
  await pool.end().catch(() => {});
  process.exit(0);
});

startServer();
