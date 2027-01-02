"use strict";

/* =========================================
   KIELMEN 636 DATAPLUG — OWNER DASHBOARD

   FEATURES:
   - Owner login and logout
   - Business statistics
   - Customer orders and delivery retry
   - Agent management and details
   - Agent rankings
   - Withdrawal management
   - SMS campaigns
   - Password-reset management
   - Website Settings
   - WhatsApp link and contact number
   - Announcement message and visibility
   - Website colours
   - Network availability

   BACKEND:
   https://kielmen-dataplug-payment-api.onrender.com
========================================= */

const OWNER_API =
  "https://kielmen-dataplug-payment-api.onrender.com";

const TOKEN_KEY = "kielmen_owner_token";

const SMS_BATCH_SIZE = 2000;
const SMS_MAX_FILE_SIZE = 2 * 1024 * 1024;

let ownerToken = null;
let refreshTimer = null;
let dashboardLoading = false;
let smsCampaignRunning = false;
let loginRunning = false;
let logoutRunning = false;
let resetCodeExpiryTimer = null;

let websiteSettingsSaving = false;
let websiteSettingsLoading = false;
let websiteSettingsDirty = false;
let websiteSettingsLoaded = false;

/* =========================================
   GENERAL HELPERS
========================================= */

function byId(id) {
  return document.getElementById(id);
}

function money(value) {
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return "—";
  }

  const amount = Number(value);

  return Number.isFinite(amount)
    ? "GH₵" + amount.toFixed(2)
    : "—";
}

function escapeHTML(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]
  );
}

function showMessage(message) {
  const element = byId("ownerMessage");

  if (element) {
    element.textContent = String(message || "");
  }
}

function setText(id, value) {
  const element = byId(id);

  if (element) {
    element.textContent =
      value === null ||
      value === undefined ||
      value === ""
        ? "—"
        : String(value);
  }
}

function showDashboard() {
  const element = byId("ownerDashboardContent");

  if (element) {
    element.style.display = "block";
  }
}

function hideDashboard() {
  const element = byId("ownerDashboardContent");

  if (element) {
    element.style.display = "none";
  }
}

function getSavedToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch (_error) {
    return "";
  }
}

function saveToken(token) {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch (_error) {
    throw new Error(
      "Your browser could not save the login session. " +
      "Please enable browser storage."
    );
  }
}

function clearToken() {
  ownerToken = null;

  websiteSettingsLoaded = false;
  websiteSettingsDirty = false;

  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch (_error) {
    // In-memory session is still cleared.
  }
}

function stopRefreshTimer() {
  if (refreshTimer !== null) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

function hideLogin() {
  const overlay = byId("ownerLoginOverlay");

  if (overlay) {
    overlay.style.display = "none";
  }
}

/* =========================================
   API REQUEST HELPER
========================================= */

async function apiRequest(path, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(options.headers || {})
  };

  if (ownerToken) {
    headers.Authorization = "Bearer " + ownerToken;
  }

  const hasContentType = Object.keys(headers).some(
    key => key.toLowerCase() === "content-type"
  );

  if (
    options.body !== undefined &&
    options.body !== null &&
    !hasContentType
  ) {
    headers["Content-Type"] = "application/json";
  }

  let response;

  try {
    response = await fetch(OWNER_API + path, {
      ...options,
      headers,
      cache: "no-store"
    });
  } catch (_error) {
    throw new Error(
      "Cannot connect to the backend. Check your internet " +
      "connection and Render service."
    );
  }

  const data = await response.json().catch(() => ({}));

  if (
    (response.status === 401 ||
      response.status === 403) &&
    path !== "/owner/login"
  ) {
    clearToken();
    stopRefreshTimer();
    hideDashboard();

    showLogin(
      "Your owner session has expired. Please log in again."
    );

    throw new Error(
      "Your owner session has expired. Please log in again."
    );
  }

  if (!response.ok) {
    throw new Error(
      data.message ||
      data.error ||
      `Server request failed with HTTP ${response.status}.`
    );
  }

  return data;
}

async function ownerRequest(path, options = {}) {
  if (!ownerToken) {
    throw new Error(
      "Please log in to your owner account."
    );
  }

  return apiRequest(path, options);
}

/* =========================================
   OWNER LOGIN SCREEN
========================================= */

function showLogin(messageText = "") {
  stopRefreshTimer();
  hideDashboard();

  let overlay = byId("ownerLoginOverlay");

  if (!overlay) {
    overlay = document.createElement("div");

    overlay.id = "ownerLoginOverlay";

    overlay.style.cssText = `
      position:fixed;
      inset:0;
      z-index:999999;
      background:#030712;
      color:#ffffff;
      display:flex;
      align-items:center;
      justify-content:center;
      padding:20px;
      font-family:Arial,sans-serif;
      overflow-y:auto;
      box-sizing:border-box;
    `;

    overlay.innerHTML = `
      <form id="ownerLoginForm" style="
        width:100%;
        max-width:420px;
        padding:25px;
        background:#111827;
        border:1px solid #374151;
        border-radius:16px;
        box-sizing:border-box;
      ">

        <h1 style="
          color:#eab308;
          font-size:25px;
        ">
          KIELMEN 636 DATAPLUG
        </h1>

        <h2>Owner Login</h2>

        <p>
          Sign in to manage your business.
        </p>

        <label for="ownerPassword">
          Owner password
        </label>

        <input
          id="ownerPassword"
          type="password"
          autocomplete="current-password"
          required
          style="
            display:block;
            width:100%;
            padding:13px;
            margin:12px 0;
            box-sizing:border-box;
            border-radius:8px;
          "
        >

        <button
          id="ownerLoginButton"
          type="submit"
          style="
            width:100%;
            padding:13px;
            border:0;
            border-radius:8px;
            background:#16a34a;
            color:white;
            font-weight:bold;
            cursor:pointer;
          "
        >
          Log In
        </button>

        <p
          id="ownerLoginMessage"
          role="status"
          aria-live="polite"
          style="overflow-wrap:anywhere"
        ></p>

      </form>
    `;

    document.body.appendChild(overlay);

    const form = byId("ownerLoginForm");

    if (form) {
      form.addEventListener(
        "submit",
        handleLogin
      );
    }
  }

  overlay.style.display = "flex";

  const message = byId("ownerLoginMessage");

  if (message) {
    message.textContent = messageText;
  }

  const passwordInput = byId("ownerPassword");

  if (passwordInput) {
    passwordInput.value = "";
  }
}

/* =========================================
   OWNER LOGIN
========================================= */

async function handleLogin(event) {
  event.preventDefault();

  if (loginRunning) return;

  const passwordInput = byId("ownerPassword");
  const message = byId("ownerLoginMessage");
  const button = byId("ownerLoginButton");

  if (
    !passwordInput ||
    !message ||
    !button
  ) {
    return;
  }

  const password = passwordInput.value;

  if (!password) {
    message.textContent =
      "Please enter your owner password.";

    return;
  }

  loginRunning = true;

  button.disabled = true;
  button.textContent = "Signing in...";
  message.textContent = "";

  try {
    const response = await fetch(
      OWNER_API + "/owner/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          password
        })
      }
    );

    const data = await response
      .json()
      .catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.message ||
        data.error ||
        `Login failed with HTTP ${response.status}.`
      );
    }

    if (!data.success || !data.token) {
      throw new Error(
        data.message ||
        "The server did not return a valid login token."
      );
    }

    saveToken(data.token);

    ownerToken = data.token;

    websiteSettingsLoaded = false;
    websiteSettingsDirty = false;

    passwordInput.value = "";

    hideLogin();
    showDashboard();

    showMessage(
      "Login successful. Loading your dashboard..."
    );

    try {
      await startDashboard();
    } catch (error) {
      showMessage(
        "You are logged in, but some dashboard data " +
        "could not load: " + error.message
      );
    }
  } catch (error) {
    clearToken();
    hideDashboard();

    message.textContent =
      error.message ||
      "Login failed. Please try again.";

    const overlay = byId(
      "ownerLoginOverlay"
    );

    if (overlay) {
      overlay.style.display = "flex";
    }
  } finally {
    loginRunning = false;

    button.disabled = false;
    button.textContent = "Log In";
  }
}

/* =========================================
   WEBSITE SETTINGS HELPERS
========================================= */

const WEBSITE_SETTINGS_DEFAULTS = {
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
    TELECEL: true,
    AIRTELTIGO: true
  }
};

function showWebsiteSettingsMessage(
  message,
  isError = false
) {
  const element = byId(
    "websiteSettingsMessage"
  );

  if (!element) {
    showMessage(message);
    return;
  }

  element.textContent =
    String(message || "");

  element.style.display = "block";

  element.style.color = isError
    ? "#f87171"
    : "#86efac";

  element.setAttribute(
    "role",
    "status"
  );

  element.setAttribute(
    "aria-live",
    "polite"
  );
}

function setWebsiteField(id, value) {
  const element = byId(id);

  if (!element) return;

  if (element.type === "checkbox") {
    element.checked = Boolean(value);
  } else {
    element.value =
      value === null ||
      value === undefined
        ? ""
        : String(value);
  }
}

function getWebsiteField(id) {
  const element = byId(id);

  if (!element) {
    throw new Error(
      "Missing Website Settings field: " + id
    );
  }

  if (element.type === "checkbox") {
    return element.checked;
  }

  return String(element.value || "").trim();
}

function validateWebsiteColour(value, name) {
  if (
    !/^#[0-9a-fA-F]{6}$/.test(value)
  ) {
    throw new Error(
      name +
      " must be a valid colour such as #d4a017."
    );
  }

  return value;
}

function validateWebsiteWhatsAppLink(value) {
  if (!value) return "";

  let parsed;

  try {
    parsed = new URL(value);
  } catch (_error) {
    throw new Error(
      "Please enter a valid WhatsApp link."
    );
  }

  const allowedHosts = [
    "wa.me",
    "whatsapp.com",
    "www.whatsapp.com",
    "chat.whatsapp.com"
  ];

  if (
    parsed.protocol !== "https:" ||
    !allowedHosts.includes(
      parsed.hostname.toLowerCase()
    )
  ) {
    throw new Error(
      "WhatsApp link must begin with " +
      "https://wa.me/, " +
      "https://whatsapp.com/, or " +
      "https://chat.whatsapp.com/."
    );
  }

  return value;
}

function collectWebsiteSettings() {
  const requiredIds = [
    "settingsWhatsappLink",
    "settingsContactNumber",
    "settingsAnnouncement",
    "settingsAnnouncementEnabled",
    "settingsPrimaryColour",
    "settingsBackgroundColour",
    "settingsAccentColour",
    "settingsTextColour",
    "settingsMtnEnabled",
    "settingsTelecelEnabled",
    "settingsAirtelTigoEnabled"
  ];

  const missing = requiredIds.filter(
    id => !byId(id)
  );

  if (missing.length) {
    throw new Error(
      "Website Settings HTML is missing: " +
      missing.join(", ")
    );
  }

  const settings = {
    whatsappLink:
      validateWebsiteWhatsAppLink(
        getWebsiteField(
          "settingsWhatsappLink"
        )
      ),

    contactNumber:
      getWebsiteField(
        "settingsContactNumber"
      ),

    announcement:
      getWebsiteField(
        "settingsAnnouncement"
      ),

    announcementEnabled:
      getWebsiteField(
        "settingsAnnouncementEnabled"
      ),

    colours: {
      primary:
        validateWebsiteColour(
          getWebsiteField(
            "settingsPrimaryColour"
          ),
          "Primary Colour"
        ),

      background:
        validateWebsiteColour(
          getWebsiteField(
            "settingsBackgroundColour"
          ),
          "Background Colour"
        ),

      accent:
        validateWebsiteColour(
          getWebsiteField(
            "settingsAccentColour"
          ),
          "Accent Colour"
        ),

      text:
        validateWebsiteColour(
          getWebsiteField(
            "settingsTextColour"
          ),
          "Text Colour"
        )
    },

    networkAvailability: {
      MTN:
        getWebsiteField(
          "settingsMtnEnabled"
        ),

      TELECEL:
        getWebsiteField(
          "settingsTelecelEnabled"
        ),

      AIRTELTIGO:
        getWebsiteField(
          "settingsAirtelTigoEnabled"
        )
    }
  };

  if (!settings.contactNumber) {
    throw new Error(
      "Please enter your customer support number."
    );
  }

  if (
    settings.contactNumber.length > 30
  ) {
    throw new Error(
      "Contact number cannot exceed 30 characters."
    );
  }

  if (
    settings.announcement.length > 1000
  ) {
    throw new Error(
      "Announcement cannot exceed 1,000 characters."
    );
  }

  return settings;
}

function populateWebsiteSettings(settings) {
  const saved = settings || {};

  const colours = {
    ...WEBSITE_SETTINGS_DEFAULTS.colours,
    ...(saved.colours || {})
  };

  const networks = {
    ...WEBSITE_SETTINGS_DEFAULTS.networkAvailability,
    ...(saved.networkAvailability || {})
  };

  setWebsiteField(
    "settingsWhatsappLink",
    saved.whatsappLink ?? ""
  );

  setWebsiteField(
    "settingsContactNumber",
    saved.contactNumber ??
    WEBSITE_SETTINGS_DEFAULTS.contactNumber
  );

  setWebsiteField(
    "settingsAnnouncement",
    saved.announcement ?? ""
  );

  setWebsiteField(
    "settingsAnnouncementEnabled",
    saved.announcementEnabled === true
  );

  setWebsiteField(
    "settingsPrimaryColour",
    colours.primary
  );

  setWebsiteField(
    "settingsBackgroundColour",
    colours.background
  );

  setWebsiteField(
    "settingsAccentColour",
    colours.accent
  );

  setWebsiteField(
    "settingsTextColour",
    colours.text
  );

  setWebsiteField(
    "settingsMtnEnabled",
    networks.MTN === true
  );

  setWebsiteField(
    "settingsTelecelEnabled",
    networks.TELECEL === true
  );

  setWebsiteField(
    "settingsAirtelTigoEnabled",
    networks.AIRTELTIGO === true
  );
}

/* =========================================
   LOAD WEBSITE SETTINGS
========================================= */

async function loadWebsiteSettings(
  force = false
) {
  if (!ownerToken) {
    throw new Error(
      "Please log in to load website settings."
    );
  }

  if (websiteSettingsLoading) {
    return;
  }

  /*
    Do not overwrite changes that the owner
    is currently editing.
  */

  if (
    websiteSettingsSaving ||
    (websiteSettingsDirty && !force)
  ) {
    return;
  }

  websiteSettingsLoading = true;

  try {
    showWebsiteSettingsMessage(
      "Loading website settings..."
    );

    const result = await ownerRequest(
      "/owner/website-settings"
    );

    if (
      !result ||
      !result.success ||
      !result.settings
    ) {
      throw new Error(
        result?.message ||
        "Unable to load website settings."
      );
    }

    /*
      The owner may have started editing while
      the request was in progress.
    */

    if (
      websiteSettingsDirty &&
      !force
    ) {
      return;
    }

    populateWebsiteSettings(
      result.settings
    );

    websiteSettingsLoaded = true;
    websiteSettingsDirty = false;

    showWebsiteSettingsMessage(
      "Website settings loaded successfully."
    );

    return result.settings;
  } catch (error) {
    console.error(
      "Load website settings error:",
      error
    );

    showWebsiteSettingsMessage(
      error.message ||
      "Could not load website settings.",
      true
    );

    throw error;
  } finally {
    websiteSettingsLoading = false;
  }
}

/* =========================================
   SAVE WEBSITE SETTINGS

   PUT /owner/website-settings

   Uses the SAME owner authentication
   as the rest of the dashboard.
========================================= */

async function saveWebsiteSettings(
  event = null
) {
  if (event) {
    event.preventDefault();
  }

  if (websiteSettingsSaving) {
    return;
  }

  if (!ownerToken) {
    showWebsiteSettingsMessage(
      "Please log in before saving website settings.",
      true
    );

    showLogin(
      "Please log in to save website settings."
    );

    return;
  }

  const form = byId(
    "websiteSettingsForm"
  );

  const saveButton = byId(
    "saveWebsiteSettings"
  );

  if (!form) {
    showWebsiteSettingsMessage(
      "Website Settings form was not found.",
      true
    );

    return;
  }

  let settings;

  try {
    settings = collectWebsiteSettings();
  } catch (error) {
    showWebsiteSettingsMessage(
      error.message,
      true
    );

    return;
  }

  websiteSettingsSaving = true;

  const originalButtonText =
    saveButton?.textContent ||
    "Save Website Settings";

  try {
    if (saveButton) {
      saveButton.disabled = true;

      saveButton.textContent =
        "Saving...";
    }

    showWebsiteSettingsMessage(
      "Saving website settings..."
    );

    const result = await ownerRequest(
      "/owner/website-settings",
      {
        method: "PUT",

        headers: {
          "Content-Type":
            "application/json"
        },

        body: JSON.stringify(
          settings
        )
      }
    );

    if (
      !result ||
      result.success !== true
    ) {
      throw new Error(
        result?.message ||
        result?.error ||
        "The backend did not confirm that settings were saved."
      );
    }

    websiteSettingsDirty = false;
    websiteSettingsLoaded = true;

    /*
      If the backend returns saved settings,
      populate the form immediately.
    */

    if (result.settings) {
      populateWebsiteSettings(
        result.settings
      );
    }

    showWebsiteSettingsMessage(
      "✅ Website settings saved successfully!"
    );

    console.log(
      "Website settings saved:",
      result
    );

  } catch (error) {
    console.error(
      "Save website settings error:",
      error
    );

    websiteSettingsDirty = true;

    showWebsiteSettingsMessage(
      "❌ " +
      (
        error.message ||
        "Could not save website settings."
      ),
      true
    );
  } finally {
    websiteSettingsSaving = false;

    if (saveButton) {
      saveButton.disabled = false;

      saveButton.textContent =
        originalButtonText;
    }
  }
}

/* =========================================
   INITIALIZE WEBSITE SETTINGS

   Supports form submission and prevents
   duplicate event listeners.
========================================= */

function initializeWebsiteSettings() {
  const form = byId(
    "websiteSettingsForm"
  );

  const saveButton = byId(
    "saveWebsiteSettings"
  );

  if (!form) {
    console.warn(
      "Website Settings form not found."
    );

    return;
  }

  if (
    !form.dataset.ownerBound
  ) {
    form.dataset.ownerBound = "true";

    form.addEventListener(
      "submit",
      saveWebsiteSettings
    );

    /*
      Track unsaved changes.
    */

    const markDirty = () => {
      websiteSettingsDirty = true;

      showWebsiteSettingsMessage(
        "You have unsaved website settings changes."
      );
    };

    form.addEventListener(
      "input",
      markDirty
    );

    form.addEventListener(
      "change",
      markDirty
    );
  }

  /*
    Ensure the Save button submits the form.
  */

  if (saveButton) {
    saveButton.type = "submit";

    /*
      If the button is outside the form,
      connect it to the form by ID.
    */

    if (
      !form.contains(saveButton)
    ) {
      saveButton.setAttribute(
        "form",
        "websiteSettingsForm"
      );
    }
  }
}

/* =========================================
   OWNER STATISTICS
========================================= */

async function loadStatistics() {
  const data = await ownerRequest(
    "/owner/stats"
  );

  if (!data.success) {
    throw new Error(
      data.message ||
      "Could not load dashboard statistics."
    );
  }

  const stats = data.stats || data;

  if (
    stats.totalOrders == null &&
    stats.totalSales == null &&
    stats.totalRevenue == null
  ) {
    throw new Error(
      "The backend response is missing the expected statistics."
    );
  }

  setText(
    "totalSales",
    money(
      stats.totalSales ??
      stats.totalRevenue
    )
  );

  const profit =
    stats.totalProfit ??
    stats.totalAgentProfit;

  setText(
    "totalProfit",
    profit == null
      ? "Not available"
      : money(profit)
  );

  setText(
    "totalOrders",
    stats.totalOrders
  );

  setText(
    "successfulDeliveries",
    stats.successfulDeliveries ??
    stats.deliveredOrders
  );

  setText(
    "pendingOrders",
    stats.pendingOrders ??
    stats.processingOrders
  );

  setText(
    "failedOrders",
    stats.failedOrders ??
    stats.failedDeliveries
  );

  setText(
    "registeredAgents",
    stats.registeredAgents
  );

  setText(
    "pendingWithdrawals",
    stats.pendingWithdrawals
  );

  setText(
    "todaySales",
    stats.todaySales == null
      ? "—"
      : money(stats.todaySales)
  );

  setText(
    "todayAgentMargin",
    stats.todayAgentMargin == null
      ? "—"
      : money(stats.todayAgentMargin)
  );

  setText(
    "activeAgents",
    stats.activeAgents
  );

  setText(
    "pendingAgents",
    stats.pendingAgents
  );

  setText(
    "suspendedAgents",
    stats.suspendedAgents
  );

  setText(
    "rejectedAgents",
    stats.rejectedAgents
  );
}

/* =========================================
   AGENT RANKINGS
========================================= */

async function loadAgentRankings() {
  const tbody = byId(
    "agentRankingsBody"
  );

  if (!tbody) return;

  tbody.innerHTML =
    '<tr><td colspan="6">Loading agent rankings...</td></tr>';

  try {
    const data = await ownerRequest(
      "/owner/agents/rankings"
    );

    if (!data.success) {
      throw new Error(
        data.message ||
        "Could not load agent rankings."
      );
    }

    const agents =
      data.rankings || [];

    if (!agents.length) {
      tbody.innerHTML =
        '<tr><td colspan="6">No agent sales found yet.</td></tr>';

      return;
    }

    tbody.innerHTML = agents
      .map((agent, index) => `
        <tr>
          <td>${index + 1}</td>

          <td>
            ${escapeHTML(
              agent.business_name ||
              agent.full_name ||
              "—"
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.agent_code || "—"
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.paid_orders ?? 0
            )}
          </td>

          <td>
            ${money(
              agent.paid_sales
            )}
          </td>

          <td>
            ${money(
              agent.estimated_agent_margin
            )}
          </td>
        </tr>
      `)
      .join("");

  } catch (error) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6">
          ${escapeHTML(error.message)}
        </td>
      </tr>
    `;

    throw error;
  }
}

/* =========================================
   CUSTOMER ORDERS
========================================= */

async function loadOrders() {
  const tbody = byId(
    "ordersTableBody"
  );

  if (!tbody) return;

  tbody.innerHTML =
    '<tr><td colspan="8">Loading orders...</td></tr>';

  const params =
    new URLSearchParams();

  const search =
    byId("orderSearch")?.value.trim() || "";

  const paymentStatus =
    byId("orderPaymentFilter")?.value || "";

  const deliveryStatus =
    byId("orderDeliveryFilter")?.value || "";

  if (search) {
    params.set("search", search);
  }

  if (paymentStatus) {
    params.set(
      "status",
      paymentStatus
    );
  }

  if (deliveryStatus) {
    params.set(
      "delivery_status",
      deliveryStatus
    );
  }

  params.set("limit", "100");

  try {
    const data = await ownerRequest(
      "/owner/orders?" +
      params.toString()
    );

    if (!data.success) {
      throw new Error(
        data.message ||
        "Could not retrieve orders."
      );
    }

    const orders =
      data.orders || [];

    if (!orders.length) {
      tbody.innerHTML =
        '<tr><td colspan="8">No orders found.</td></tr>';

      return;
    }

    tbody.innerHTML = orders.map(
      order => {
        const payment = String(
          order.status || ""
        ).toLowerCase();

        const delivery = String(
  order.delivery_status || ""
).toLowerCase();

const deliveryLabel =
  delivery === "refunded"
    ? "Refunded"
    : delivery === "on_hold"
      ? "On Hold"
      : ["processing", "waiting", "pending"].includes(delivery)
        ? "Processing"
        : delivery === "delivered"
          ? "Delivered"
          : delivery === "failed"
            ? "Failed"
            : order.delivery_status || "—";


const canRetry =
  payment === "paid" &&
  delivery === "failed" &&
  !order.supplier_reference;

const canRetriggerCancelled =
  payment === "paid" &&
  delivery === "failed" &&
  Boolean(order.supplier_reference);

const canRecoverRefunded =
  payment === "paid" &&
  delivery === "refunded";


        return `
          <tr>
            <td>
              ${escapeHTML(
                order.reference
              )}
            </td>

            <td>
              ${escapeHTML(
                order.phone
              )}
            </td>

            <td>
              ${escapeHTML(
                order.network
              )}
            </td>

            <td>
              ${escapeHTML(
                order.bundle
              )}
            </td>

            <td>
              ${money(
                order.amount
              )}
            </td>

            <td>
              ${escapeHTML(
                order.status
              )}
            </td>

            <td>
  ${escapeHTML(
    deliveryLabel
  )}
</td>

                        <td>
              ${
                 canRetriggerCancelled
  ? `
    <button
      type="button"
      class="button"
      style="
        background:#7c3aed;
        color:white;
        padding:9px 12px;
      "
      data-retrigger-cancelled="${
        escapeHTML(order.reference)
      }"
    >
      Re-trigger Cancelled
    </button>
  `
  :
                canRecoverRefunded
                  ? `
                    <button
                      type="button"
                      class="button"
                      style="
                        background:#15803d;
                        color:white;
                        padding:9px 12px;
                      "
                      data-recover-refunded="${
                        escapeHTML(order.reference)
                      }"
                    >
                      Recover Refunded
                    </button>
                  `
                  : canRetry
                    ? `
                      <button
                        type="button"
                        class="button"
                        style="
                          background:#ca8a04;
                          color:#030712;
                          padding:9px 12px;
                        "
                        data-retry-delivery="${
                          escapeHTML(order.reference)
                        }"
                      >
                        Retry Delivery
                      </button>
                    `
                    : "—"
              }
            </td>
          </tr>
        `;
      }
    ).join("");

  } catch (error) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8">
          ${escapeHTML(error.message)}
        </td>
      </tr>
    `;

    throw error;
  }
}

/* =========================================
   RETRY FAILED DATA DELIVERY
========================================= */

async function retryOrderDelivery(
  reference,
  button
) {
  if (!ownerToken) {
    showLogin(
      "Please log in to continue."
    );

    return;
  }

  const confirmed = window.confirm(
    "Retry delivery for this order?\n\n" +
    "Reference: " + reference + "\n\n" +
    "The customer has already paid. " +
    "No new payment will be taken.\n\n" +
    "Check whether the supplier accepted " +
    "the original purchase first. " +
    "Retrying could cause duplicate delivery " +
    "if the original request was processed " +
    "despite an earlier error.\n\n" +
    "Continue?"
  );

  if (!confirmed) return;

  if (button) {
    button.disabled = true;
    button.textContent = "Retrying...";
  }

  showMessage(
    "Retrying delivery for " +
    reference + "..."
  );

  try {
    const data = await ownerRequest(
      "/owner/orders/" +
      encodeURIComponent(reference) +
      "/retry-delivery",
      {
        method: "POST",
        body: JSON.stringify({})
      }
    );

    showMessage(
      data.message ||
      "Retry request processed. " +
      "Check the delivery status."
    );

    await loadOrders();

  } catch (error) {
    showMessage(
      "Retry result: " +
      error.message +
      ". Check the order and supplier status " +
      "before retrying again."
    );

    await loadOrders()
      .catch(() => {});

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent =
        "Retry Delivery";
    }
  }
}

/* =========================================
   RETRY ALL ELIGIBLE FAILED ORDERS
========================================= */

async function retryAllFailedOrders(button) {
  if (!ownerToken) {
    showLogin(
      "Please log in to continue."
    );

    return;
  }

  const confirmed = window.confirm(
    "RETRY ALL ELIGIBLE FAILED ORDERS?\n\n" +
    "This will check ALL paid failed orders " +
    "in your database, not only the orders " +
    "currently displayed.\n\n" +
    "Only orders clearly recorded as failed " +
    "because of insufficient DataMart balance " +
    "and without a supplier reference will be retried.\n\n" +
    "Orders already accepted by DataMart will be skipped.\n\n" +
    "Make sure your DataMart wallet has enough money.\n\n" +
    "Continue?"
  );

  if (!confirmed) return;

  if (button) {
    button.disabled = true;
    button.textContent = "Processing All...";
  }

  showMessage(
    "Retry All is processing eligible failed orders. Please wait..."
  );

  try {
    const data = await ownerRequest(
      "/owner/orders/retry-all",
      {
        method: "POST",
        body: JSON.stringify({})
      }
    );

    const summary = data.summary || {};

    showMessage(
      "RETRY ALL FINISHED\n\n" +
      "Attempted: " + (summary.attempted || 0) + "\n" +
      "Accepted by DataMart: " + (summary.accepted || 0) + "\n" +
      "Failed: " + (summary.failed || 0) + "\n" +
      "Skipped: " + (summary.skipped || 0) + "\n\n" +
      (data.message || "")
    );

    console.log(
      "Retry All details:",
      summary.details || []
    );

    await loadOrders();

  } catch (error) {
    showMessage(
      "Retry All error: " + error.message
    );

    await loadOrders().catch(() => {});

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Retry All Failed Orders";
    }
  }
}
/* =========================================
   AGENT MANAGEMENT
========================================= */

async function loadAgents() {
  const tbody = byId(
    "agentsTableBody"
  );

  if (!tbody) return;

  tbody.innerHTML =
    '<tr><td colspan="7">Loading agents...</td></tr>';

  try {
    const data = await ownerRequest(
      "/owner/agents"
    );

    if (!data.success) {
      throw new Error(
        data.message ||
        "Could not retrieve agents."
      );
    }

    let agents =
      data.agents || [];

    const search = (
      byId("agentSearch")?.value || ""
    ).trim().toLowerCase();

    if (search) {
      agents = agents.filter(
        agent =>
          [
            agent.agent_code,
            agent.full_name,
            agent.business_name,
            agent.email,
            agent.phone
          ].some(
            value =>
              String(value || "")
                .toLowerCase()
                .includes(search)
          )
      );
    }

    if (!agents.length) {
      tbody.innerHTML =
        '<tr><td colspan="7">No agents found.</td></tr>';

      return;
    }

    tbody.innerHTML = agents.map(
      agent => `
        <tr>
          <td>
            ${escapeHTML(
              agent.agent_code
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.full_name
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.business_name
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.status
            )}
          </td>

          <td>
            ${escapeHTML(
              agent.total_orders ?? 0
            )}
          </td>

          <td>
            ${money(
              agent.paid_sales
            )}
          </td>

          <td>
            <button
              type="button"
              data-agent-details="${
                escapeHTML(agent.id)
              }"
            >
              View Details
            </button>
          </td>
        </tr>
      `
    ).join("");

  } catch (error) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7">
          ${escapeHTML(error.message)}
        </td>
      </tr>
    `;

    throw error;
  }
}

/* =========================================
   INDIVIDUAL AGENT DETAILS
========================================= */

async function loadAgentDetails(id) {
  const panel = byId(
    "agentDetails"
  );

  if (!panel) return;

  // Make the details panel visible before loading.
  panel.classList.remove("hidden");

  panel.textContent =
    "Loading agent details...";

  try {
    const data = await ownerRequest(
      "/owner/agents/" +
      encodeURIComponent(id) +
      "/details"
    );

    if (!data.success) {
      throw new Error(
        data.message ||
        "Could not load agent details."
      );
    }

    const agent =
      data.agent || {};

    const stats =
      data.stats || {};

    const orders =
      data.orders || [];

    const withdrawals =
      data.withdrawals || [];

    panel.innerHTML = `
      <h3>
        ${escapeHTML(
          agent.business_name || "Agent"
        )}
      </h3>

      <p>
        Name:
        ${escapeHTML(
          agent.full_name
        )}
      </p>

      <p>
        Agent code:
        ${escapeHTML(
          agent.agent_code
        )}
      </p>

      <p>
        Email:
        ${escapeHTML(
          agent.email
        )}
      </p>

      <p>
        Phone:
        ${escapeHTML(
          agent.phone
        )}
      </p>

      <p>
        Status:
        ${escapeHTML(
          agent.status
        )}
      </p>

      <p>
        Total orders:
        ${escapeHTML(
          stats.totalOrders ?? 0
        )}
      </p>

      <p>
        Paid orders:
        ${escapeHTML(
          stats.paidOrders ?? 0
        )}
      </p>

      <p>
        Delivered orders:
        ${escapeHTML(
          stats.deliveredOrders ?? 0
        )}
      </p>

      <p>
        Total sales:
        ${money(
          stats.totalSales
        )}
      </p>

      <p>
        Estimated agent margin:
        ${money(
          stats.estimatedProfit ??
          stats.totalProfit
        )}
      </p>

      <h4>Recent Orders</h4>

      <div style="overflow-x:auto">
        <table style="
          width:100%;
          min-width:600px;
        ">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Phone</th>
              <th>Network</th>
              <th>Bundle</th>
              <th>Amount</th>
              <th>Payment</th>
              <th>Delivery</th>
            </tr>
          </thead>

          <tbody>
            ${
              orders.length
                ? orders.map(
                    order => `
                      <tr>
                        <td>
                          ${escapeHTML(
                            order.reference
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            order.phone
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            order.network
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            order.bundle
                          )}
                        </td>

                        <td>
                          ${money(
                            order.amount
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            order.status
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            order.delivery_status
                          )}
                        </td>
                      </tr>
                    `
                  ).join("")
                : `
                  <tr>
                    <td colspan="7">
                      No orders found.
                    </td>
                  </tr>
                `
            }
          </tbody>
        </table>
      </div>

      <h4>Withdrawal History</h4>

      <div style="overflow-x:auto">
        <table style="
          width:100%;
          min-width:500px;
        ">
          <thead>
            <tr>
              <th>Amount</th>
              <th>MoMo Number</th>
              <th>Provider</th>
              <th>Status</th>
            </tr>
          </thead>

          <tbody>
            ${
              withdrawals.length
                ? withdrawals.map(
                    item => `
                      <tr>
                        <td>
                          ${money(
                            item.amount
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            item.phone
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            item.provider
                          )}
                        </td>

                        <td>
                          ${escapeHTML(
                            item.status
                          )}
                        </td>
                      </tr>
                    `
                  ).join("")
                : `
                  <tr>
                    <td colspan="4">
                      No withdrawal history.
                    </td>
                  </tr>
                `
            }
          </tbody>
        </table>
      </div>
    `;

  } catch (error) {
    panel.textContent =
      error.message;
  }
}

/* =========================================
   WITHDRAWAL MANAGEMENT
========================================= */

async function loadWithdrawals() {
  const tbody = byId(
    "withdrawalsTableBody"
  );

  if (!tbody) return;

  tbody.innerHTML =
    '<tr><td colspan="7">Loading withdrawals...</td></tr>';

  try {
    const data = await ownerRequest(
      "/owner/withdrawals"
    );

    if (!data.success) {
      throw new Error(
        data.message ||
        "Could not retrieve withdrawals."
      );
    }

    const withdrawals =
      data.withdrawals || [];

    const pending =
      withdrawals.filter(
        item =>
          String(
            item.status || ""
          ).toLowerCase() === "pending"
      );

    setText(
      "ownerPendingCount",
      pending.length
    );

    setText(
      "ownerPendingAmount",
      money(
        pending.reduce(
          (total, item) =>
            total +
            Number(item.amount || 0),
          0
        )
      )
    );

    if (!withdrawals.length) {
      tbody.innerHTML =
        '<tr><td colspan="7">No withdrawal requests found.</td></tr>';

      return;
    }

    tbody.innerHTML =
      withdrawals.map(
        item => {
          const isPending =
            String(
              item.status || ""
            ).toLowerCase() === "pending";

          return `
            <tr>
              <td>
                ${escapeHTML(
                  item.id
                )}
              </td>

              <td>
                ${escapeHTML(
                  item.business_name ||
                  item.full_name ||
                  item.agent_code ||
                  "—"
                )}
              </td>

              <td>
                ${money(
                  item.amount
                )}
              </td>

              <td>
                ${escapeHTML(
                  item.phone
                )}
              </td>

              <td>
                ${escapeHTML(
                  item.provider
                )}
              </td>

              <td>
                ${escapeHTML(
                  item.status
                )}
              </td>

              <td>
                ${
                  isPending
                    ? `
                      <button
                        type="button"
                        data-withdrawal-paid="${
                          escapeHTML(item.id)
                        }"
                      >
                        Mark Paid
                      </button>

                      <button
                        type="button"
                        data-withdrawal-reject="${
                          escapeHTML(item.id)
                        }"
                      >
                        Reject
                      </button>
                    `
                    : escapeHTML(
                        item.status
                      )
                }
              </td>
            </tr>
          `;
        }
      ).join("");

  } catch (error) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7">
          ${escapeHTML(error.message)}
        </td>
      </tr>
    `;

    throw error;
  }
}


// ======================================================
// KIELMEN OWNER MANUAL MOBILE MONEY TRANSFER
// ======================================================

async function initializeKielmenManualTransfer() {
  const form = byId("kielmenManualTransferForm");
  const networkSelect = byId("kielmenTransferNetwork");
  const button = byId("kielmenTransferButton");
  const status = byId("kielmenTransferStatus");

  if (!form || !networkSelect || !button || !status) {
    return;
  }

  if (form.dataset.bound === "true") {
    return;
  }

  form.dataset.bound = "true";

  try {
    status.textContent = "Loading Paystack mobile money networks...";

    const networkData = await ownerRequest(
      "/owner/manual-momo-networks"
    );

    if (!networkData.success || !networkData.networks?.length) {
      throw new Error("No mobile money networks are currently available.");
    }

    networkSelect.innerHTML =
      '<option value="">Choose network</option>' +
      networkData.networks.map(network =>
        `<option value="${escapeHTML(network.code)}">${escapeHTML(network.name)}</option>`
      ).join("");

    status.textContent = "Ready. Enter the recipient details.";

  } catch (error) {
    status.textContent = error.message;
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (button.disabled) return;

    const name = byId("kielmenTransferName").value.trim();
    const phone = byId("kielmenTransferPhone").value.trim();
    const bankCode = networkSelect.value;
    const amount = Number(
      byId("kielmenTransferAmount").value
    );

    if (!name || !phone || !bankCode || !Number.isFinite(amount)) {
      status.textContent = "Complete all transfer details.";
      return;
    }

    const confirmed = window.confirm(
      "Confirm KIELMEN manual transfer?\n\n" +
      "Recipient: " + name + "\n" +
      "Phone: " + phone + "\n" +
      "Amount: GH₵" + amount.toFixed(2) + "\n\n" +
      "This will send a real Paystack transfer request."
    );

    if (!confirmed) return;

    button.disabled = true;
    button.textContent = "SENDING...";
    status.textContent = "Submitting transfer to Paystack...";

    try {
      const result = await ownerRequest(
        "/owner/manual-momo-transfer",
        {
          method: "POST",
          body: JSON.stringify({
            name,
            phone,
            bankCode,
            amount
          })
        }
      );

      if (!result.success) {
        throw new Error(result.message || "Transfer failed.");
      }

      status.textContent =
        "Paystack response: " + result.transferStatus +
        " | Amount: GH₵" + Number(result.amount).toFixed(2) +
        " | Recipient: " + result.recipientPhone +
        " | Reference: " + result.reference;

      if (
        ["success", "pending"].includes(
          String(result.transferStatus).toLowerCase()
        )
      ) {
        form.reset();

        // Reload the network list after resetting the form.
        networkSelect.innerHTML =
          '<option value="">Reload the dashboard to select a network again</option>';
      }

    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "SEND MONEY";
    }
  });
}

/* =========================================
   LIVE AGENT PROFIT BALANCES
========================================= */

async function loadAgentProfitBalances() {
  const tbody = byId("liveAgentProfitBalancesBody");

  if (!tbody) return;

  const data = await ownerRequest(
    "/owner/agent-profit-balances"
  );

  if (!data.success) {
    throw new Error(
      data.message || "Could not load agent profit balances."
    );
  }

  const agents = data.agents || [];
  const totals = data.totals || {};

  setText(
    "liveTotalAgentProfit",
    money(totals.total_profit)
  );

  setText(
    "liveAvailableAgentProfit",
    money(totals.available_withdrawal)
  );

  setText(
    "liveAgentProfitPaid",
    money(totals.total_paid)
  );

  setText(
    "liveAgentProfitPending",
    money(totals.pending_amount)
  );

  if (!agents.length) {
    tbody.innerHTML =
      '<tr><td colspan="7">No agents registered yet.</td></tr>';

    return;
  }

  tbody.innerHTML = agents.map(agent => {
    const refs = (agent.references || [])
      .map(item => `
        <div class="small">
          <strong>${escapeHTML(item.reference)}</strong>
          — ${money(item.profit)}
        </div>
      `)
      .join("");

    return `
      <tr>
        <td>
          ${escapeHTML(
            agent.business_name ||
            agent.full_name ||
            "—"
          )}
        </td>

        <td>${escapeHTML(agent.agent_code || agent.agent_id)}</td>

        <td>${money(agent.total_profit)}</td>

        <td>${money(agent.total_paid)}</td>

        <td>${money(agent.pending_amount)}</td>

        <td><strong>${money(agent.available_withdrawal)}</strong></td>

        <td>
          ${refs || "No profit references"}
        </td>
      </tr>
    `;
  }).join("");

  setText(
    "liveAgentProfitUpdated",
    "Last updated: " + new Date().toLocaleTimeString()
  );
}


/* =========================================
   UPDATE WITHDRAWAL STATUS

   This updates status only.
   It does not send Mobile Money.
========================================= */

async function updateWithdrawalStatus(id, status) {
  const promptMessage =
    status === "paid"
      ? "Have you successfully completed the Mobile Money transfer? Only continue if the money has actually been sent."
      : "Are you sure you want to reject this withdrawal?";

  if (!window.confirm(promptMessage)) {
    return;
  }

  try {
    const data = await ownerRequest(
      "/owner/withdrawals/" +
      encodeURIComponent(id) +
      "/status",
      {
        method: "PATCH",
        body: JSON.stringify({
          status,
          transferConfirmed: status === "paid"
        })
      }
    );

    showMessage(
      data.message || "Withdrawal status updated."
    );

    if (status === "paid" && data.smsQueued) {
      showMessage(
        "Withdrawal paid. Confirmation SMS added to the queue."
      );
    }

    await Promise.all([
      loadStatistics(),
      loadWithdrawals()
    ]);

  } catch (error) {
    showMessage(error.message);
  }
}

/* =========================================
   SMS PHONE NUMBER NORMALIZATION
========================================= */

function normalizeGhanaNumber(value) {
  let number = String(value || "")
    .trim()
    .replace(/[\s()-]/g, "");

  if (number.startsWith("00233")) {
    number = "+" + number.slice(2);

  } else if (number.startsWith("233")) {
    number = "+" + number;

  } else if (/^0\d{9}$/.test(number)) {
    number = "+233" + number.slice(1);
  }

  return number;
}

function getSmsRecipients() {
  const box = byId("smsRecipients");

  if (!box) {
    return {
      valid: [],
      invalid: []
    };
  }

  const numbers = box.value
    .split(/[\n,;]+/)
    .map(normalizeGhanaNumber)
    .filter(Boolean);

  const unique = [...new Set(numbers)];

  return {
    valid: unique.filter(number =>
      /^\+233\d{9}$/.test(number)
    ),

    invalid: unique.filter(number =>
      !/^\+233\d{9}$/.test(number)
    )
  };
}

function updateSmsRecipientCount() {
  const count = byId("smsRecipientCount");
  const result = getSmsRecipients();

  if (count) {
    count.textContent =
      `Recipients: ${result.valid.length}` +
      (
        result.invalid.length
          ? ` | Invalid numbers: ${result.invalid.length}`
          : ""
      );
  }

  return result;
}


/* =========================================
   SMS CONTACT FILE UPLOAD
========================================= */

async function handleSmsFileUpload(event) {
  const input = event.target;
  const file = input.files && input.files[0];

  if (!file) return;

  const recipientsBox = byId("smsRecipients");
  const statusBox = byId("smsCampaignStatus");

  if (!recipientsBox) {
    input.value = "";
    return;
  }

  if (!/\.(txt|csv)$/i.test(file.name)) {
    alert("Please select a TXT or CSV file.");
    input.value = "";
    return;
  }

  if (
    typeof SMS_MAX_FILE_SIZE !== "undefined" &&
    file.size > SMS_MAX_FILE_SIZE
  ) {
    alert("The file must be smaller than 2 MB.");
    input.value = "";
    return;
  }

  try {
    const content = await file.text();

    const matches =
      content.match(
        /(?:\+233|00233|233|0)\s*[\d\s()-]{8,18}/g
      ) || [];

    const extracted = matches
      .map(normalizeGhanaNumber)
      .filter(number =>
        /^\+233\d{9}$/.test(number)
      );

    const existing = getSmsRecipients().valid;

    const combined = [
      ...new Set([
        ...existing,
        ...extracted
      ])
    ];

    recipientsBox.value = combined.join("\n");

    recipientsBox.dispatchEvent(
      new Event("input", {
        bubbles: true
      })
    );

    updateSmsRecipientCount();

    const resultMessage =
      `${extracted.length} valid phone number(s) found. ` +
      `${combined.length} unique number(s) are now in your list.`;

    if (statusBox) {
      statusBox.textContent = resultMessage;
    }

    alert(resultMessage);

  } catch (error) {
    console.error("SMS file upload error:", error);

    alert(
      "Unable to read this file. Please try another TXT or CSV file."
    );

  } finally {
    input.value = "";
  }
}


/* =========================================
   SMS SEGMENT ESTIMATION
========================================= */

function estimateSmsSegments(message) {
  const gsmCharacters =
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ " +
    "!\"#$%&'()*+,-./0123456789:;<=>?¡" +
    "ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿" +
    "abcdefghijklmnopqrstuvwxyzäöñüà";

  const gsmExtensionCharacters =
    "^{}\\[~]|€";

  let gsm7 = true;
  let units = 0;

  for (const char of message) {
    if (gsmCharacters.includes(char)) {
      units += 1;

    } else if (gsmExtensionCharacters.includes(char)) {
      units += 2;

    } else {
      gsm7 = false;
      break;
    }
  }

  if (!gsm7) {
    return message.length <= 70
      ? 1
      : Math.ceil(message.length / 67);
  }

  return units <= 160
    ? 1
    : Math.ceil(units / 153);
}


/* =========================================
   SMS CAMPAIGN ESTIMATION
========================================= */

function estimateSmsCampaign() {
  const message =
    byId("smsMessage")?.value.trim() || "";

  const status =
    byId("smsCampaignStatus");

  const recipients =
    updateSmsRecipientCount();

  if (!status) return null;

  if (!message) {
    status.textContent =
      "Please enter your SMS message.";

    return null;
  }

  if (message.length > 1000) {
    status.textContent =
      "Your message cannot exceed 1,000 characters.";

    return null;
  }

  if (recipients.invalid.length) {
    status.textContent =
      `Please correct ${recipients.invalid.length} invalid number(s).`;

    return null;
  }

  if (!recipients.valid.length) {
    status.textContent =
      "Please enter or upload customer phone numbers.";

    return null;
  }

  if (recipients.valid.length > 5000) {
    status.textContent =
      "A campaign cannot contain more than 5,000 unique numbers.";

    return null;
  }

  const segments =
    estimateSmsSegments(message);

  status.textContent =
    `Recipients: ${recipients.valid.length}. ` +
    `Estimated SMS segments per recipient: ${segments}. ` +
    "This campaign will be added to the SMS queue, not delivered immediately.";

  return {
    message,
    recipients: recipients.valid,
    segments
  };
}


/* =========================================
   SEND SMS CAMPAIGN
========================================= */

async function sendSmsCampaign() {
  if (smsCampaignRunning) {
    return;
  }

  const status =
    byId("smsCampaignStatus");

  const sendButton =
    byId("sendSmsCampaign");

  const estimateButton =
    byId("estimateSmsCost");

  if (!status || !sendButton) {
    return;
  }

  if (!ownerToken) {
    status.textContent =
      "Please log in to your owner account before submitting a campaign.";

    showLogin();
    return;
  }

  const campaign =
    estimateSmsCampaign();

  if (!campaign) return;

  const consentConfirmed =
    window.confirm(
      "Confirm promotional SMS campaign\n\n" +
      `Recipients: ${campaign.recipients.length}\n` +
      `Estimated segments per recipient: ${campaign.segments}\n\n` +
      "I confirm that every number in this imported or pasted list " +
      "belongs to someone who agreed to receive promotional messages.\n\n" +
      "Previously opted-out contacts will be skipped.\n\n" +
      "Continue?"
    );

  if (!consentConfirmed) {
    return;
  }

  smsCampaignRunning = true;

  sendButton.disabled = true;

  if (estimateButton) {
    estimateButton.disabled = true;
  }

  status.textContent =
    "Submitting your campaign to the SMS queue...";

  try {
    const data = await ownerRequest(
      "/owner/sms/campaigns",
      {
        method: "POST",

        body: JSON.stringify({
          name:
            "KIELMEN636 Promotion " +
            new Date().toLocaleString(),

          message: campaign.message,

          recipients: campaign.recipients,

          consentConfirmed: true
        })
      }
    );

    if (!data || !data.success) {
      throw new Error(
        data?.message ||
        "The server could not queue this campaign."
      );
    }

    const accepted =
      Number(data.recipientCount || 0);

    const skipped =
      Number(data.skippedCount || 0);

    status.textContent =
      "Campaign successfully added to the SMS queue.\n\n" +
      `Recipients queued: ${accepted}\n` +
      `Skipped contacts: ${skipped}\n\n` +
      "IMPORTANT: These messages have been queued, not delivered. " +
      "An SMS gateway and delivery worker must be configured before " +
      "messages can actually reach customers.";

    alert(
      "Campaign queued successfully.\n\n" +
      `Recipients queued: ${accepted}\n` +
      `Skipped contacts: ${skipped}\n\n` +
      "SMS delivery is not yet confirmed."
    );

  } catch (error) {
    console.error("SMS campaign error:", error);

    status.textContent =
      "Campaign submission failed: " +
      (error.message || "Unknown error.");

  } finally {
    smsCampaignRunning = false;

    sendButton.disabled = false;

    if (estimateButton) {
      estimateButton.disabled = false;
    }
  }
}

/* =========================================
   SEND AGENT ANNOUNCEMENT
========================================= */

async function sendAgentAnnouncement() {
  const messageBox = byId("agentAnnouncementMessage");
  const statusBox = byId("agentAnnouncementStatus");
  const sendButton = byId("sendAgentAnnouncement");

  if (!messageBox || !statusBox || !sendButton) {
    return;
  }

  const message = messageBox.value.trim();

  if (!message) {
    statusBox.textContent = "Please enter your announcement.";
    return;
  }

  if (message.length > 1000) {
    statusBox.textContent =
      "Announcement cannot exceed 1,000 characters.";
    return;
  }

  if (!window.confirm(
    "Send this announcement to all registered agents?"
  )) {
    return;
  }

  sendButton.disabled = true;
  statusBox.textContent = "Submitting announcement...";

  try {
    const data = await ownerRequest(
      "/owner/sms/announcements",
      {
        method: "POST",
        body: JSON.stringify({ message })
      }
    );

    if (!data || !data.success) {
      throw new Error(
        data?.message || "Could not send announcement."
      );
    }

    statusBox.textContent =
      "Announcement queued successfully. Recipients: " +
      Number(data.recipientCount || 0);

    messageBox.value = "";

  } catch (error) {
    statusBox.textContent =
      "Announcement failed: " + error.message;

  } finally {
    sendButton.disabled = false;
  }
}
/* =========================================
   SMS INITIALIZATION
========================================= */

function initializeSmsCampaign() {
     const announcementButton = byId(
    "sendAgentAnnouncement"
  );

  if (
    announcementButton &&
    !announcementButton.dataset.ownerBound
  ) {
    announcementButton.dataset.ownerBound = "true";

    announcementButton.addEventListener(
      "click",
      sendAgentAnnouncement
    );
  }
  const fileInput =
    byId("smsContactFile");

  const recipientsBox =
    byId("smsRecipients");

  const messageBox =
    byId("smsMessage");

  const estimateButton =
    byId("estimateSmsCost");

  const sendButton =
    byId("sendSmsCampaign");


  if (
    fileInput &&
    !fileInput.dataset.ownerBound
  ) {
    fileInput.dataset.ownerBound = "true";

    fileInput.addEventListener(
      "change",
      handleSmsFileUpload
    );
  }


  if (
    recipientsBox &&
    !recipientsBox.dataset.ownerBound
  ) {
    recipientsBox.dataset.ownerBound = "true";

    recipientsBox.addEventListener(
      "input",
      () => {
        updateSmsRecipientCount();

        const status =
          byId("smsCampaignStatus");

        if (status) {
          status.textContent = "";
        }
      }
    );
  }


  if (
    messageBox &&
    !messageBox.dataset.ownerBound
  ) {
    messageBox.dataset.ownerBound = "true";

    messageBox.addEventListener(
      "input",
      () => {
        const status =
          byId("smsCampaignStatus");

        if (status) {
          status.textContent = "";
        }
      }
    );
  }


  if (
    estimateButton &&
    !estimateButton.dataset.ownerBound
  ) {
    estimateButton.dataset.ownerBound = "true";

    estimateButton.addEventListener(
      "click",
      estimateSmsCampaign
    );
  }


  if (
    sendButton &&
    !sendButton.dataset.ownerBound
  ) {
    sendButton.dataset.ownerBound = "true";

    sendButton.addEventListener(
      "click",
      sendSmsCampaign
    );
  }

  updateSmsRecipientCount();
}


/* =========================================
   PASSWORD RESET MANAGEMENT
========================================= */

/* =========================================
   PASSWORD RESET MANAGEMENT
========================================= */

function showPasswordResetMessage(
  message,
  isError = false
) {
  const element =
    byId("passwordResetMessage");

  if (!element) {
    showMessage(message);
    return;
  }

  element.textContent =
    String(message || "");

  element.style.color =
    isError
      ? "#dc2626"
      : "#16a34a";
}

function formatResetDate(value) {
  if (!value) {
    return "Unknown";
  }

  const date =
    new Date(value);

  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    return String(value);
  }

  return date.toLocaleString();
}

function setResetCodePanelVisible(
  visible
) {
  const panel =
    byId("passwordResetCodePanel");

  if (!panel) {
    console.error(
      "Password reset code panel not found."
    );
    return;
  }

  panel.classList.toggle(
    "hidden",
    !visible
  );

  panel.style.display =
    visible ? "block" : "none";
}

function clearResetCodeExpiryTimer() {
  if (
    resetCodeExpiryTimer !== null
  ) {
    clearInterval(
      resetCodeExpiryTimer
    );

    resetCodeExpiryTimer =
      null;
  }
}

function displayResetCode(
  code,
  expiresAt
) {
  const codeElement =
    byId("passwordResetGeneratedCode");

  const expiryElement =
    byId("passwordResetCodeExpiry");

  if (!codeElement) {
    alert("Generated Reset Code: " + code);
    return;
  }

  // Display the actual code inside the input.
  codeElement.value = String(code);

  // Make the reset-code panel visible.
  setResetCodePanelVisible(true);

  clearResetCodeExpiryTimer();

  const expiryDate =
    expiresAt
      ? new Date(expiresAt)
      : new Date(Date.now() + 10 * 60 * 1000);

  function updateCountdown() {
    if (!expiryElement) return;

    const remaining =
      expiryDate.getTime() - Date.now();

    if (remaining <= 0) {
      expiryElement.value = "Code expired";
      clearResetCodeExpiryTimer();
      return;
    }

    const totalSeconds =
      Math.floor(remaining / 1000);

    const minutes =
      Math.floor(totalSeconds / 60);

    const seconds =
      totalSeconds % 60;

    expiryElement.value =
      `Expires in ${minutes}:` +
      String(seconds).padStart(2, "0");
  }

  updateCountdown();

  resetCodeExpiryTimer =
    setInterval(updateCountdown, 1000);

  // Bring the generated code into view.
const panel = byId("passwordResetCodePanel");

if (panel) {
  panel.scrollIntoView({
    behavior: "smooth",
    block: "center"
  });
}

} // END OF displayResetCode()

async function loadPasswordResetRequests() {
  const tbody =
    byId("passwordResetRequestsBody");

  if (!tbody) return;

  if (!ownerToken) {
    tbody.innerHTML =
      '<tr><td colspan="6">Log in to view password-reset requests.</td></tr>';

    return;
  }

  tbody.innerHTML =
    '<tr><td colspan="6">Loading password-reset requests...</td></tr>';

  try {
    const data = await ownerRequest(
      "/owner/password-reset/requests"
    );

    if (
      data.success === false
    ) {
      throw new Error(
        data.message ||
        "Could not load password-reset requests."
      );
    }

    const requests =
      Array.isArray(data)
        ? data
        : (data.requests || []);

    if (!requests.length) {
      tbody.innerHTML =
        '<tr><td colspan="6">No password-reset requests found.</td></tr>';

      showPasswordResetMessage(
        "There are currently no password-reset requests."
      );

      return;
    }

    tbody.innerHTML =
      requests.map(
        request => {
          const id =
            Number(request.id);

          const status =
            String(
              request.status ||
              "pending"
            ).toLowerCase();

          const validId =
            Number.isSafeInteger(id) &&
            id > 0;

          let actions = "—";

          if (
            validId &&
            status === "pending"
          ) {
            actions = `
              <button
                type="button"
                data-reset-review="${id}"
                data-reset-status="approved"
              >
                Approve
              </button>

              <button
                type="button"
                data-reset-review="${id}"
                data-reset-status="rejected"
              >
                Reject
              </button>
            `;

          } else if (
            validId &&
            status === "approved"
          ) {
            actions = `
              <button
                type="button"
                data-reset-generate="${id}"
              >
                Generate Reset Code
              </button>
            `;
          }

          return `
            <tr>
              <td>
                ${escapeHTML(
                  request.full_name ||
                  "Agent"
                )}
              </td>

              <td>
                ${escapeHTML(
                  request.email ||
                  "—"
                )}
              </td>

              <td>
                ${escapeHTML(
                  request.phone ||
                  "Not provided"
                )}
              </td>

              <td>
                ${escapeHTML(
                  status.toUpperCase()
                )}
              </td>

              <td>
                ${escapeHTML(
                  formatResetDate(
                    request.created_at
                  )
                )}
              </td>

              <td>
                ${actions}
              </td>
            </tr>
          `;
        }
      ).join("");

    showPasswordResetMessage(
      `${requests.length} password-reset request(s) loaded.`
    );

  } catch (error) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6">
          ${escapeHTML(
            error.message
          )}
        </td>
      </tr>
    `;

    showPasswordResetMessage(
      error.message ||
      "Could not load password-reset requests.",
      true
    );

    throw error;
  }
}

async function reviewPasswordResetRequest(
  id,
  status
) {
  if (
    !["approved", "rejected"]
      .includes(status)
  ) {
    showPasswordResetMessage(
      "Invalid request status.",
      true
    );

    return;
  }

  if (!ownerToken) {
    showLogin(
      "Please log in to manage password-reset requests."
    );

    return;
  }

  const action =
    status === "approved"
      ? "approve"
      : "reject";

  if (
    !window.confirm(
      `Are you sure you want to ${action} this password-reset request?`
    )
  ) {
    return;
  }

  try {
    const data = await ownerRequest(
      `/owner/password-reset/requests/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          status
        })
      }
    );

    if (
      data.success === false
    ) {
      throw new Error(
        data.message ||
        "The request could not be updated."
      );
    }

    showPasswordResetMessage(
      data.message ||
      `Password-reset request ${status}.`
    );

    await loadPasswordResetRequests();

  } catch (error) {
    showPasswordResetMessage(
      error.message ||
      "Could not update the request.",
      true
    );
  }
}

async function generatePasswordResetCode(
  id,
  button = null
) {
  if (!ownerToken) {
    showLogin(
      "Please log in to generate a reset code."
    );

    return;
  }

  if (
    !window.confirm(
      "Generate a one-time password-reset code for this approved agent?\n\n" +
      "Give the code only to the verified agent through their registered contact channel."
    )
  ) {
    return;
  }

  if (button) {
    button.disabled = true;

    button.textContent =
      "Generating...";
  }

  try {
    const data = await ownerRequest(
      `/owner/password-reset/requests/${encodeURIComponent(id)}/code`,
      {
        method: "POST",
        body: JSON.stringify({})
      }
    );

    if (
      data.success === false
    ) {
      throw new Error(
        data.message ||
        "Could not generate a reset code."
      );
    }

    const code =
      data.code ||
      data.resetCode;

    if (!code) {
      throw new Error(
        "The server did not return a reset code."
      );
    }

    displayResetCode(
      code,
      data.expiresAt ||
      data.expires_at ||
      null
    );

    showPasswordResetMessage(
      "Reset code generated. Give it only to the verified agent."
    );

    await loadPasswordResetRequests();

  } catch (error) {
    showPasswordResetMessage(
      error.message ||
      "Could not generate the reset code.",
      true
    );

  } finally {
    if (button) {
      button.disabled = false;

      button.textContent =
        "Generate Reset Code";
    }
  }
}

async function copyPasswordResetCode() {
  const codeElement =
    byId("passwordResetGeneratedCode");

  const code =
    codeElement?.value
      ?.trim() || "";

  if (!code) {
    showPasswordResetMessage(
      "There is no reset code to copy.",
      true
    );

    return;
  }

  try {
    await navigator.clipboard
      .writeText(code);

    showPasswordResetMessage(
      "Reset code copied. Share it only with the verified agent."
    );

  } catch (_error) {
    showPasswordResetMessage(
      "Automatic copying failed. Select and copy the code manually.",
      true
    );
  }
}

function closePasswordResetCodePanel() {
  setResetCodePanelVisible(
    false
  );

  clearResetCodeExpiryTimer();

  const codeElement =
    byId("passwordResetGeneratedCode");

  const expiryElement =
    byId("passwordResetCodeExpiry");

  if (codeElement) {
    codeElement.value = "";
  }

  if (expiryElement) {
    expiryElement.value = "";
  }
}

function initializePasswordResetManagement() {
  const tbody =
    byId("passwordResetRequestsBody");

  const refreshButton =
    byId("refreshPasswordResets");

  const copyButton =
    byId("copyPasswordResetCode");

  const closeButton =
    byId("closePasswordResetCode");

  if (
    tbody &&
    !tbody.dataset.ownerBound
  ) {
    tbody.dataset.ownerBound =
      "true";

    tbody.addEventListener(
      "click",
      event => {
        const reviewButton =
          event.target.closest(
            "[data-reset-review]"
          );

        if (reviewButton) {
          reviewPasswordResetRequest(
            reviewButton.dataset.resetReview,
            reviewButton.dataset.resetStatus
          );

          return;
        }

        const generateButton =
          event.target.closest(
            "[data-reset-generate]"
          );

        if (generateButton) {
          generatePasswordResetCode(
            generateButton.dataset.resetGenerate,
            generateButton
          );
        }
      }
    );
  }

  if (
    refreshButton &&
    !refreshButton.dataset.ownerBound
  ) {
    refreshButton.dataset.ownerBound =
      "true";

    refreshButton.addEventListener(
      "click",
      () => {
        loadPasswordResetRequests()
          .catch(() => {});
      }
    );
  }

  if (
    copyButton &&
    !copyButton.dataset.ownerBound
  ) {
    copyButton.dataset.ownerBound =
      "true";

    copyButton.addEventListener(
      "click",
      copyPasswordResetCode
    );
  }

  if (
    closeButton &&
    !closeButton.dataset.ownerBound
  ) {
    closeButton.dataset.ownerBound =
      "true";

    closeButton.addEventListener(
      "click",
      closePasswordResetCodePanel
    );
  }
}

// ======================================================
// DAILY PROFIT REPORT
// ======================================================


async function loadDailyProfitReport() {
  const dateInput = byId("profitReportDate");

  if (!dateInput) return;

  const date = dateInput.value;

  if (!date) return;

  const reportBody = byId("dailyProfitLeaderboard");
  const historyBody = byId("profitHistoryBody");

  if (reportBody) {
    reportBody.innerHTML =
      '<tr><td colspan="4">Loading agent rankings...</td></tr>';
  }

  if (historyBody) {
    historyBody.innerHTML =
      '<tr><td colspan="5">Loading profit history...</td></tr>';
  }

  try {
    const [data, rankingData, historyData] =
      await Promise.all([
        ownerRequest(
          "/owner/profit-report?date=" +
          encodeURIComponent(date)
        ),

        ownerRequest(
          "/owner/daily-agent-profit-rankings?date=" +
          encodeURIComponent(date)
        ),

        ownerRequest("/owner/profit-history")
      ]);

    if (!data.success) {
      throw new Error(
        data.message || "Could not load profit report."
      );
    }

    if (!rankingData.success) {
      throw new Error(
        rankingData.message ||
        "Could not load daily agent rankings."
      );
    }

    if (!historyData.success) {
      throw new Error(
        historyData.message ||
        "Could not load profit history."
      );
    }

    // DAILY PROFIT CARDS

    byId("dailyAgentProfit").textContent =
      money(data.agent_profit);

    byId("dailyPublicProfit").textContent =
      money(data.public_profit);

    byId("dailyDepositFees").textContent =
      money(data.deposit_fees);

    byId("dailyTotalProfit").textContent =
      money(data.total_profit);

    byId("profitReportOrderCounts").textContent =
      "Agent orders: " + data.agent_order_count +
      " | Public orders: " + data.public_order_count +
      " | Successful deposits: " + data.deposit_count;

    byId("profitReportMissingCosts").textContent =
      "Orders without recorded supplier cost: " +
      data.missing_supplier_cost_count;


    // DAILY AGENT PROFIT LEADERBOARD

    if (reportBody) {
      const agents = rankingData.rankings || [];

      if (!agents.length) {
        reportBody.innerHTML = `
          <tr>
            <td colspan="4">
              No agent profit recorded for ${escapeHTML(date)}.
            </td>
          </tr>
        `;
      } else {
        reportBody.innerHTML = agents
          .map((agent, index) => `
            <tr>
              <td>${index + 1}</td>

              <td>
                ${escapeHTML(
                  agent.business_name ||
                  agent.full_name ||
                  "—"
                )}
              </td>

              <td>
                ${Number(agent.order_count || 0)}
              </td>

              <td>
                ${money(agent.profit)}
              </td>
            </tr>
          `)
          .join("");
      }
    }


    // LAST 30 DAYS PROFIT HISTORY

    if (historyBody) {
      const history = historyData.history || [];

      if (!history.length) {
        historyBody.innerHTML = `
          <tr>
            <td colspan="5">
              No profit history is available yet.
            </td>
          </tr>
        `;
      } else {
        historyBody.innerHTML = history
          .map(day => `
            <tr>
              <td>${escapeHTML(
                String(day.report_date).slice(0, 10)
              )}</td>

              <td>${money(day.agent_profit)}</td>

              <td>${money(day.public_profit)}</td>

              <td>${money(day.deposit_fees)}</td>

              <td><strong>${money(day.total_profit)}</strong></td>
            </tr>
          `)
          .join("");
      }
    }

  } catch (error) {
    console.error("Daily profit report error:", error);

    if (reportBody) {
      reportBody.innerHTML = `
        <tr>
          <td colspan="4">
            ${escapeHTML(error.message)}
          </td>
        </tr>
      `;
    }

    if (historyBody) {
      historyBody.innerHTML = `
        <tr>
          <td colspan="5">
            Could not load profit history.
          </td>
        </tr>
      `;
    }

    throw error;
  }
}



// ======================================================
// PROFIT REPORT DATE AND AUTOMATIC LIVE REFRESH
// ======================================================

function initializeProfitReport() {
  const dateInput = byId("profitReportDate");
  const searchButton = byId("searchProfitReport");

  if (!dateInput || !searchButton) return;

  if (!dateInput.value) {
    const ghanaDate = new Intl.DateTimeFormat(
      "en-CA",
      { timeZone: "Africa/Accra" }
    ).format(new Date());

    dateInput.value = ghanaDate;
  }

  // Manual search
  searchButton.onclick = () => {
    loadDailyProfitReport().catch(error => {
      console.error("Daily profit report error:", error);
    });
  };

  // Load immediately when the report initializes
  loadDailyProfitReport().catch(error => {
    console.error("Daily profit report error:", error);
  });

  // Automatically refresh every 15 seconds.
  // Prevent duplicate refresh timers.
  if (!dateInput.dataset.autoRefreshBound) {
    dateInput.dataset.autoRefreshBound = "true";

    
setInterval(() => {
  if (document.visibilityState === "visible") {

    loadDailyProfitReport().catch(error => {
      console.error("Automatic profit refresh error:", error);
    });

    loadAgentProfitBalances().catch(error => {
      console.error("Live agent profit refresh error:", error);
    });

  }
}, 15000);
  }
}

/* =========================================
   DASHBOARD REFRESH
========================================= */

async function loadDashboard() {
  if (!ownerToken) {
    showLogin(
      "Please log in to continue."
    );

    return;
  }

  if (
    dashboardLoading
  ) {
    return;
  }

  dashboardLoading = true;

  showMessage(
    "Refreshing dashboard..."
  );

  try {
    /*
      Website Settings are loaded once initially.

      They are not reloaded automatically every
      minute while the owner may be editing.
    */

    const tasks = [
      {
        name: "Statistics",
        run: loadStatistics
      },
      {
        name: "Orders",
        run: loadOrders
      },
      {
        name: "Agents",
        run: loadAgents
      },
      {
        name: "Withdrawals",
        run: loadWithdrawals
      },
       {
  name: "Live Agent Profit Balances",
  run: loadAgentProfitBalances
},
      {
        name: "Agent Rankings",
        run: loadAgentRankings
      },
      {
        name: "Password Reset Requests",
        run: loadPasswordResetRequests
      }
    ];

    if (
      !websiteSettingsLoaded &&
      !websiteSettingsDirty &&
      !websiteSettingsSaving
    ) {
      tasks.push({
        name: "Website Settings",
        run: loadWebsiteSettings
      });
    }

    const results =
      await Promise.allSettled(
        tasks.map(
          task => task.run()
        )
      );

    const failures =
      results
        .map(
          (result, index) => ({
            result,
            name:
              tasks[index].name
          })
        )
        .filter(
          item =>
            item.result.status ===
            "rejected"
        );

    if (
      failures.length
    ) {
      showMessage(
        "Some sections failed: " +
        failures.map(
          item =>
            `${item.name}: ${
              item.result.reason?.message ||
              "Unknown error"
            }`
        ).join(" | ")
      );

    } else {
      showMessage(
        "Dashboard updated successfully."
      );
    }

  } finally {
    dashboardLoading = false;
  }
}

/* =========================================
   START DASHBOARD
========================================= */

async function startDashboard() {
  if (!ownerToken) {
    showLogin();
    return;
  }

  showDashboard();

  await loadDashboard();
initializeProfitReport();
await initializeKielmenManualTransfer();

  stopRefreshTimer();

  if (ownerToken) {
    refreshTimer = setInterval(
      () => {
        loadDashboard()
          .catch(
            error => {
              showMessage(
                error.message
              );
            }
          );
      },
      60000
    );
  }
}

/* =========================================
   LOGOUT
========================================= */

async function logoutOwner() {
  if (
    logoutRunning
  ) {
    return;
  }

  logoutRunning = true;

  const oldToken =
    ownerToken;

  clearToken();
  stopRefreshTimer();
  hideDashboard();

  closePasswordResetCodePanel();

  showLogin(
    "You have been logged out successfully."
  );

  try {
    if (oldToken) {
      await fetch(
        OWNER_API + "/owner/logout",
        {
          method: "POST",
          headers: {
            Authorization:
              "Bearer " + oldToken
          }
        }
      );
    }

  } catch (_error) {
    // Local logout already completed.

  } finally {
    logoutRunning = false;
  }
}

/* =========================================
   EVENT LISTENERS
========================================= */


async function initializeStoreAppearance() {
  const christmasEnabled = byId("christmasEnabled");
  const musicEnabled = byId("musicEnabled");
  const imageInput = byId("christmasImage");
  const musicInput = byId("christmasMusic");
  const saveButton = byId("saveStoreAppearance");
  const status = byId("storeAppearanceStatus");

  if (!christmasEnabled || !musicEnabled || !saveButton) {
    return;
  }

  const readFile = file => new Promise((resolve, reject) => {
    if (!file) return resolve(null);

    if (file.size > 4 * 1024 * 1024) {
      return reject(new Error("Each file must be 4 MB or smaller."));
    }

    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read uploaded file."));
    reader.readAsDataURL(file);
  });

  async function loadSettings() {
    const response = await fetch(
      OWNER_API + "/owner/store-appearance",
      {
        headers: {
          Authorization: "Bearer " + ownerToken
        }
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.message || "Could not load appearance settings.");
    }

    christmasEnabled.checked = result.settings.christmasEnabled;
    musicEnabled.checked = result.settings.musicEnabled;
  }

  if (!saveButton.dataset.ownerBound) {
    saveButton.dataset.ownerBound = "true";

    saveButton.addEventListener("click", async () => {
      try {
        saveButton.disabled = true;
        status.textContent = "Saving...";

        const image = imageInput.files[0] || null;
        const music = musicInput.files[0] || null;

        const imageData = await readFile(image);
        const musicData = await readFile(music);

        const response = await fetch(
          OWNER_API + "/owner/store-appearance",
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + ownerToken
            },
            body: JSON.stringify({
              christmasEnabled: christmasEnabled.checked,
              musicEnabled: musicEnabled.checked,
              imageData,
              imageType: image ? image.type : null,
              musicData,
              musicType: music ? music.type : null
            })
          }
        );

        const result = await response.json();

        if (!response.ok || !result.success) {
          throw new Error(result.message || "Could not save settings.");
        }

        imageInput.value = "";
        musicInput.value = "";
        status.textContent = "Store appearance saved successfully.";

      } catch (error) {
        status.textContent = error.message;

      } finally {
        saveButton.disabled = false;
      }
    });
  }

  try {
    await loadSettings();
  } catch (error) {
    status.textContent = error.message;
  }
}

function initializeOwnerDashboard() {
  hideDashboard();

  const navLinks =
    document.querySelectorAll(
      ".owner-nav .nav-link"
    );

  navLinks.forEach(
    link => {
      if (
        link.dataset.ownerBound
      ) {
        return;
      }

      link.dataset.ownerBound =
        "true";

      link.addEventListener(
        "click",
        () => {
          navLinks.forEach(
            item =>
              item.classList.remove(
                "active"
              )
          );

          link.classList.add(
            "active"
          );
        }
      );
    }
  );

  /* OWNER LOGOUT */

  const logoutButton =
    byId("ownerLogoutButton");

  if (
    logoutButton &&
    !logoutButton.dataset.ownerBound
  ) {
    logoutButton.dataset.ownerBound =
      "true";

    logoutButton.addEventListener(
      "click",
      logoutOwner
    );
  }

  /* DASHBOARD REFRESH */

  const refreshButton =
    byId("refreshDashboard");

  if (
    refreshButton &&
    !refreshButton.dataset.ownerBound
  ) {
    refreshButton.dataset.ownerBound =
      "true";

    refreshButton.addEventListener(
      "click",
      () => {
        loadDashboard()
          .catch(
            error => {
              showMessage(
                error.message
              );
            }
          );
      }
    );
  }

  /* SEARCH ORDERS */

  const searchOrdersButton =
    byId("searchOrders");

  if (
    searchOrdersButton &&
    !searchOrdersButton.dataset.ownerBound
  ) {
    searchOrdersButton.dataset.ownerBound =
      "true";

    searchOrdersButton.addEventListener(
      "click",
      () => {
        loadOrders()
          .catch(
            error => {
              showMessage(
                error.message
              );
            }
          );
      }
    );
  }

  /* RETRY DELIVERY */

  const ordersBody =
    byId("ordersTableBody");

  if (
    ordersBody &&
    !ordersBody.dataset.ownerBound
  ) {
    ordersBody.dataset.ownerBound =
      "true";

        ordersBody.addEventListener(
      "click",
      event => {
        const retryButton =
          event.target.closest(
            "[data-retry-delivery]"
          );

        const recoverButton =
          event.target.closest(
            "[data-recover-refunded]"
          );
         const cancelledButton =
  event.target.closest(
    "[data-retrigger-cancelled]"
  );

        if (retryButton && !retryButton.disabled) {
          retryOrderDelivery(
            retryButton.dataset.retryDelivery,
            retryButton
          );

          return;
        }

        if (recoverButton && !recoverButton.disabled) {
          recoverRefundedOrder(
            recoverButton.dataset.recoverRefunded,
            recoverButton
          );
        }
         if (
  cancelledButton &&
  !cancelledButton.disabled
) {
  retriggerCancelledOrder(
    cancelledButton.dataset.retriggerCancelled,
    cancelledButton
  );
             }
      }
    );
  }
     
/* =========================================
   RE-TRIGGER ONE CANCELLED DATAMART ORDER
========================================= */

async function retriggerCancelledOrder(
  reference,
  button
) {
  if (!ownerToken) {
    showLogin("Please log in to continue.");
    return;
  }

  if (!reference) {
    showMessage("Order reference is missing.");
    return;
  }

  const confirmed = window.confirm(
    "RE-TRIGGER THIS CANCELLED ORDER?\n\n" +
    "Reference: " + reference + "\n\n" +
    "IMPORTANT:\n" +
    "1. Confirm the original DataMart order is cancelled.\n" +
    "2. Confirm the refund has returned to your DataMart wallet.\n" +
    "3. A new purchase will deduct money from that wallet.\n" +
    "4. The customer will NOT pay again.\n\n" +
    "Have you confirmed the wallet refund?\n\n" +
    "Continue?"
  );

  if (!confirmed) return;

  const originalText =
    button?.textContent || "Re-trigger Cancelled";

  try {
    if (button) {
      button.disabled = true;
      button.textContent = "Re-triggering...";
    }

    showMessage(
      "Checking cancellation and wallet refund for " +
      reference + "..."
    );

    const result = await ownerRequest(
      "/owner/orders/" +
      encodeURIComponent(reference) +
      "/retrigger-cancelled",
      {
        method: "POST",
        body: JSON.stringify({
          confirmWalletRefund: true
        })
      }
    );

    if (!result || result.success !== true) {
      throw new Error(
        result?.message ||
        "The server did not confirm the new purchase."
      );
    }

    showMessage(
      result.message ||
      "DataMart accepted the new purchase. Check delivery status."
    );

  } catch (error) {
    showMessage(
      "Re-trigger result: " + error.message +
      ". Check DataMart before trying again."
    );

  } finally {
    await loadOrders().catch(() => {});

    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

     

/* =========================================
   RECOVER ONE REFUNDED ORDER
========================================= */

async function recoverRefundedOrder(
  reference,
  button
) {
  if (!ownerToken) {
    showLogin("Please log in to continue.");
    return;
  }

  if (!reference) {
    showMessage("Order reference is missing.");
    return;
  }

  const confirmed = window.confirm(
    "RECOVER THIS REFUNDED ORDER?\n\n" +
    "Reference: " + reference + "\n\n" +
    "The purchase will use your DataMart wallet.\n" +
    "The customer will NOT pay again.\n\n" +
    "Continue?"
  );

  if (!confirmed) return;

  const originalText =
    button?.textContent || "Recover Refunded";

  try {
    if (button) {
      button.disabled = true;
      button.textContent = "Recovering...";
    }

    showMessage(
      "Recovering order " + reference + "..."
    );

    const result = await ownerRequest(
      "/owner/orders/" +
      encodeURIComponent(reference) +
      "/recover-refunded",
      {
        method: "POST",
        body: JSON.stringify({})
      }
    );

    if (!result || result.success !== true) {
      throw new Error(
        result?.message ||
        "The server did not confirm recovery."
      );
    }

    showMessage(
      result.message ||
      "Recovery request accepted. Check delivery status."
    );

  } catch (error) {
    showMessage(
      "Recovery failed: " + error.message
    );

  } finally {
    await loadOrders().catch(() => {});

    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}


/* =========================================
   LOAD REFUNDED RECOVERY CANDIDATES
========================================= */

async function loadRefundedRecoveryCandidates() {
  const result = await ownerRequest(
    "/owner/orders/refunded-recovery-candidates"
  );

  if (!result || result.success !== true) {
    throw new Error(
      result?.message ||
      "Could not load refunded orders."
    );
  }

  return Array.isArray(result.orders)
    ? result.orders
    : [];
}


/* =========================================
   RECOVER ALL REFUNDED ORDERS
========================================= */

async function recoverAllRefundedOrders(button) {
  if (!ownerToken) {
    showLogin("Please log in to continue.");
    return;
  }

  const originalText =
    button?.textContent ||
    "Recover All Refunded Orders";

  try {
    if (button) {
      button.disabled = true;
      button.textContent = "Loading orders...";
    }

    showMessage(
      "Checking all eligible refunded orders..."
    );

    const orders =
      await loadRefundedRecoveryCandidates();

    if (orders.length === 0) {
      showMessage(
        "There are no eligible refunded orders to recover."
      );
      return;
    }

    const confirmed = window.confirm(
      "FOUND " + orders.length +
      " REFUNDED ORDER(S).\n\n" +
      "Recover them one at a time using your DataMart wallet?\n\n" +
      "Customers will NOT pay again.\n\n" +
      "Continue?"
    );

    if (!confirmed) return;

    let successful = 0;
    let failed = 0;

    for (let i = 0; i < orders.length; i++) {
      const reference = orders[i].reference;

      if (!reference) {
        failed++;
        continue;
      }

      if (button) {
        button.textContent =
          "Recovering " + (i + 1) +
          " of " + orders.length;
      }

      showMessage(
        "Recovering " + reference +
        " (" + (i + 1) +
        " of " + orders.length + ")..."
      );

      try {
        const result = await ownerRequest(
          "/owner/orders/" +
          encodeURIComponent(reference) +
          "/recover-refunded",
          {
            method: "POST",
            body: JSON.stringify({})
          }
        );

        if (!result || result.success !== true) {
          throw new Error(
            result?.message ||
            "Recovery was not confirmed."
          );
        }

        successful++;

      } catch (error) {
        failed++;

        console.error(
          "Recovery failed for " + reference,
          error
        );
      }
    }

    await loadOrders();

    showMessage(
      "RECOVERY FINISHED\n\n" +
      "Successful: " + successful + "\n" +
      "Failed: " + failed + "\n" +
      "Total checked: " + orders.length
    );

  } catch (error) {
    showMessage(
      "Recover All error: " + error.message
    );

    await loadOrders().catch(() => {});

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}


/* =========================================
   RECOVER ALL BUTTON LISTENER
========================================= */

const recoverAllButton = byId(
  "recoverAllRefundedOrders"
);

if (
  recoverAllButton &&
  !recoverAllButton.dataset.ownerBound
) {
  recoverAllButton.dataset.ownerBound = "true";

  recoverAllButton.addEventListener(
    "click",
    () => {
      recoverAllRefundedOrders(
        recoverAllButton
      );
    }
  );
}


/* =========================================
   RETRY ALL BUTTON
========================================= */

const retryAllButton = byId(
  "retryAllOrders"
);

if (
  retryAllButton &&
  !retryAllButton.dataset.ownerBound
) {
  retryAllButton.dataset.ownerBound = "true";

  retryAllButton.addEventListener(
    "click",
    () => {
      retryAllFailedOrders(
        retryAllButton
      );
    }
  );
}
  /* ORDER SEARCH ENTER */

  const orderSearch =
    byId("orderSearch");

  if (
    orderSearch &&
    !orderSearch.dataset.ownerBound
  ) {
    orderSearch.dataset.ownerBound =
      "true";

    orderSearch.addEventListener(
      "keydown",
      event => {
        if (
          event.key === "Enter"
        ) {
          event.preventDefault();

          loadOrders()
            .catch(
              error => {
                showMessage(
                  error.message
                );
              }
            );
        }
      }
    );
  }

  /* AGENT SEARCH */

  const agentSearch =
    byId("agentSearch");

  if (
    agentSearch &&
    !agentSearch.dataset.ownerBound
  ) {
    agentSearch.dataset.ownerBound =
      "true";

    agentSearch.addEventListener(
      "input",
      () => {
        loadAgents()
          .catch(
            error => {
              showMessage(
                error.message
              );
            }
          );
      }
    );
  }

  /* AGENT DETAILS */

  const agentsBody =
    byId("agentsTableBody");

  if (
    agentsBody &&
    !agentsBody.dataset.ownerBound
  ) {
    agentsBody.dataset.ownerBound =
      "true";

    agentsBody.addEventListener(
      "click",
      event => {
        const button =
          event.target.closest(
            "[data-agent-details]"
          );

        if (button) {
          loadAgentDetails(
            button.dataset.agentDetails
          );
        }
      }
    );
  }

  /* WITHDRAWAL ACTIONS */

  const withdrawalsBody =
    byId("withdrawalsTableBody");

  if (
    withdrawalsBody &&
    !withdrawalsBody.dataset.ownerBound
  ) {
    withdrawalsBody.dataset.ownerBound =
      "true";

    withdrawalsBody.addEventListener(
      "click",
      event => {
        const paidButton =
          event.target.closest(
            "[data-withdrawal-paid]"
          );

        const rejectButton =
          event.target.closest(
            "[data-withdrawal-reject]"
          );

        if (paidButton) {
          updateWithdrawalStatus(
            paidButton.dataset.withdrawalPaid,
            "paid"
          );
        }

        if (rejectButton) {
          updateWithdrawalStatus(
            rejectButton.dataset.withdrawalReject,
            "rejected"
          );
        }
      }
    );
  }

  /* WEBSITE SETTINGS */

  initializeWebsiteSettings();
   initializeStoreAppearance();

  /* SMS CAMPAIGN */

  initializeSmsCampaign();

  /* PASSWORD RESET */

  initializePasswordResetManagement();

  /* RESTORE OWNER SESSION */

  ownerToken =
    getSavedToken();

  if (ownerToken) {
    startDashboard()
      .catch(
        error => {
          showMessage(
            error.message
          );
        }
      );

  } else {
    showLogin();
  }
}

/* =========================================
   INITIALIZE ONCE
========================================= */

if (
  document.readyState === "loading"
) {
  document.addEventListener(
    "DOMContentLoaded",
    initializeOwnerDashboard,
    {
      once: true
    }
  );

} else {
  initializeOwnerDashboard();
     }
