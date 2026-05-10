// index.js (Velotube API) — FULL FILE (copy/paste)
// ✅ FIXES included:
// - SMTP 465 auto uses secure=true (even without SMTP_SECURE)
// - Uses APP_BASE_URL for verify/reset links (so staging links are correct)
// - Reads SMTP_FROM (and/or MAIL_FROM) properly and builds "Name <email>"
// - Logs SMTP verify/send errors (so you finally see why reset mail fails)

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const crypto = require("crypto");

const app = express();

// ---- basic hardening / caching
app.disable("etag");
app.use(cors());
app.use(express.json({ limit: "1mb" }));

// no-cache for API responses (helps with stale data)
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Surrogate-Control", "no-store");
  next();
});

// ---- env
const {
  APP_BASE_URL,

  DB_HOST,
  DB_USER,
  DB_PASS,
  DB_NAME,

  JWT_SECRET,

  SMTP_HOST,
  SMTP_PORT,
  SMTP_USER,
  SMTP_PASS,
  SMTP_SECURE,
  SMTP_FROM,
  MAIL_FROM,

  RESET_TTL_MIN,
  VERIFY_TTL_HOURS,
} = process.env;

if (!JWT_SECRET) {
  console.error("Missing JWT_SECRET in env");
}

// ---- MySQL pool
const pool = mysql.createPool({
  host: DB_HOST || "localhost",
  user: DB_USER,
  password: DB_PASS,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  multipleStatements: false,
  timezone: "Z",
});

// ---- Mail transporter
let transporter = null;

function resolveFromEmail() {
  const mf = String(MAIL_FROM || "").trim();
  if (mf) return mf;

  const sf = String(SMTP_FROM || "").trim();
  if (sf) {
    // if already "Name <email@domain>"
    if (sf.includes("<") && sf.includes(">")) return sf;
    // if only "Name", attach SMTP_USER
    if (SMTP_USER) return `${sf} <${SMTP_USER}>`;
    return sf;
  }

  return SMTP_USER || "no-reply@velotube.local";
}
const FROM_EMAIL = resolveFromEmail();

try {
  if (SMTP_HOST && SMTP_USER && SMTP_PASS) {
    const port = Number(SMTP_PORT || 587);
    const secure = port === 465 || String(SMTP_SECURE || "").toLowerCase() === "true";

    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure, // ✅ important for 465
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });

    // helpful log on boot
    transporter.verify().then(
      () => console.log("SMTP OK"),
      (e) => console.error("SMTP VERIFY FAIL:", e?.message || e)
    );
  } else {
    console.warn("SMTP not configured (missing SMTP_HOST/SMTP_USER/SMTP_PASS) -> mail disabled");
  }
} catch (e) {
  console.warn("Mailer disabled:", e.message);
}

// ---- helpers
function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex");
}

function publicBaseUrl(req) {
  const proto = (req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = (req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return `${proto}://${host}`;
}

// prefer explicit APP_BASE_URL (staging/prod correct links)
function appBaseUrl(req) {
  const b = String(APP_BASE_URL || "").trim();
  if (b) return b.replace(/\/+$/, "");
  return publicBaseUrl(req);
}

function pickVimeoId(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const m = s.match(/(\d{6,})/); // vimeo ids are numeric
  return m ? m[1] : s;
}

async function fetchVimeoThumb(vimeoIdOrUrl) {
  // Vimeo oEmbed (no auth required) often returns thumbnail_url
  try {
    const url = String(vimeoIdOrUrl || "").includes("vimeo.com")
      ? String(vimeoIdOrUrl)
      : `https://vimeo.com/${pickVimeoId(vimeoIdOrUrl)}`;

    const r = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.thumbnail_url ? String(j.thumbnail_url) : null;
  } catch (_) {
    return null;
  }
}

// ---- auth middleware (DB-check so block works immediately, even with old token)
async function auth(req, res, next) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });

  const token = h.slice(7).trim();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const userId = Number(payload.id);
    if (!Number.isFinite(userId)) return res.status(401).json({ error: "Bad token" });

    const [rows] = await pool.query(
      "SELECT id, email, role, email_verified, is_blocked FROM users WHERE id=? LIMIT 1",
      [userId]
    );
    if (!rows.length) return res.status(401).json({ error: "User not found" });

    const u = rows[0];
    if (Number(u.is_blocked) === 1) return res.status(403).json({ error: "Blocked" });

    req.user = {
      id: Number(u.id),
      email: u.email,
      role: u.role || "user",
      email_verified: Number(u.email_verified || 0),
      is_blocked: Number(u.is_blocked || 0),
    };
    next();
  } catch (e) {
    return res.status(401).json({ error: "Invalid token" });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || String(req.user.role).toLowerCase() !== "admin") {
    return res.status(403).json({ error: "Forbidden" });
  }
  next();
}

// ---- health
app.get("/api/health", (req, res) => res.json({ ok: true }));

/* =========================
   AUTH
========================= */

app.post("/api/auth/register", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const name = req.body.name ? String(req.body.name).trim() : null;

  if (!email) return res.status(400).json({ error: "Email required" });
  if (!password || password.length < 6) return res.status(400).json({ error: "Password too short" });

  try {
    const password_hash = await bcrypt.hash(password, 10);

    // create user
    const [ins] = await pool.query(
      "INSERT INTO users (email, password_hash, name, role, email_verified, is_blocked, created_at) VALUES (?,?,?,?,0,0,NOW())",
      [email, password_hash, name, "user"]
    );

    const userId = ins.insertId;

    // create verify token (table)
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const ttlH = Number(VERIFY_TTL_HOURS || 48);
    const expires = new Date(Date.now() + ttlH * 60 * 60 * 1000);

    await pool.query(
      "INSERT INTO email_verify_tokens (user_id, token_hash, expires_at, created_at) VALUES (?,?,?,NOW())",
      [userId, tokenHash, expires]
    );

    const link = `${appBaseUrl(req)}/verify.html?token=${token}`;

    if (transporter) {
      const subject = "Velotube – potrditev emaila";
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.5">
          <h2>Potrditev emaila</h2>
          <p>Klikni na link za potrditev:</p>
          <p><a href="${link}">${link}</a></p>
          <p>Link velja ${ttlH} ur.</p>
        </div>
      `;
      try {
        await transporter.sendMail({ from: FROM_EMAIL, to: email, subject, html });
      } catch (e) {
        console.error("SMTP SEND FAIL (register verify):", e?.message || e);
      }
    }

    return res.json({ ok: true, message: "Registered. Check email." });
  } catch (e) {
    if (e && e.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "Email already exists" });
    }
    return res.status(500).json({ error: "Register failed", code: e.code, message: e.message });
  }
});

app.post("/api/auth/resend", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!email) return res.status(400).json({ error: "Email required" });

  try {
    const [rows] = await pool.query(
      "SELECT id, email_verified, is_blocked FROM users WHERE email=? LIMIT 1",
      [email]
    );
    // always OK to avoid email enumeration
    if (!rows.length) return res.json({ ok: true });

    const u = rows[0];
    if (Number(u.is_blocked) === 1) return res.json({ ok: true });
    if (Number(u.email_verified) === 1) return res.json({ ok: true });

    // delete old tokens (optional)
    await pool.query("DELETE FROM email_verify_tokens WHERE user_id=?", [u.id]).catch(() => {});

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const ttlH = Number(VERIFY_TTL_HOURS || 48);
    const expires = new Date(Date.now() + ttlH * 60 * 60 * 1000);

    await pool.query(
      "INSERT INTO email_verify_tokens (user_id, token_hash, expires_at, created_at) VALUES (?,?,?,NOW())",
      [u.id, tokenHash, expires]
    );

    const link = `${appBaseUrl(req)}/verify.html?token=${token}`;

    if (transporter) {
      const subject = "Velotube – ponovna potrditev emaila";
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.5">
          <h2>Potrditev emaila</h2>
          <p>Klikni na link:</p>
          <p><a href="${link}">${link}</a></p>
          <p>Link velja ${ttlH} ur.</p>
        </div>
      `;
      try {
        await transporter.sendMail({ from: FROM_EMAIL, to: email, subject, html });
      } catch (e) {
        console.error("SMTP SEND FAIL (resend verify):", e?.message || e);
      }
    }

    return res.json({ ok: true });
  } catch (e) {
    return res.json({ ok: true });
  }
});

// verify email (called by verify.html)
app.get("/api/auth/verify", async (req, res) => {
  const token = String(req.query.token || "").trim();
  if (!token) return res.status(400).json({ error: "Token required" });

  try {
    const tokenHash = sha256Hex(token);
    const [rows] = await pool.query(
      "SELECT user_id FROM email_verify_tokens WHERE token_hash=? AND expires_at > NOW() LIMIT 1",
      [tokenHash]
    );
    if (!rows.length) return res.status(400).json({ error: "Invalid or expired token" });

    const userId = rows[0].user_id;

    await pool.query("UPDATE users SET email_verified=1 WHERE id=?", [userId]);
    await pool.query("DELETE FROM email_verify_tokens WHERE user_id=?", [userId]).catch(() => {});
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: "Verify failed", code: e.code, message: e.message });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!email) return res.status(400).json({ error: "Email required" });
  if (!password) return res.status(400).json({ error: "Password required" });

  try {
    const [rows] = await pool.query(
      "SELECT id, email, password_hash, name, role, email_verified, is_blocked FROM users WHERE email=? LIMIT 1",
      [email]
    );
    if (!rows.length) return res.status(401).json({ error: "Bad credentials" });

    const u = rows[0];
    if (Number(u.is_blocked) === 1) return res.status(403).json({ error: "Blocked" });
    if (Number(u.email_verified) !== 1) return res.status(403).json({ error: "Email not verified" });

    const ok = await bcrypt.compare(password, u.password_hash);
    if (!ok) return res.status(401).json({ error: "Bad credentials" });

    const token = jwt.sign({ id: u.id, email: u.email, role: u.role || "user" }, JWT_SECRET, {
      expiresIn: "7d",
    });

    return res.json({
      ok: true,
      token,
      user: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        email_verified: u.email_verified,
      },
    });
  } catch (e) {
    return res.status(500).json({ error: "Login failed", code: e.code, message: e.message });
  }
});

/* =========================
   FORGOT / RESET
========================= */

// Public forgot (by email)
app.post("/api/auth/forgot", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!email) return res.status(400).json({ error: "Email required" });

  try {
    const [rows] = await pool.query("SELECT id, email, is_blocked FROM users WHERE email=? LIMIT 1", [email]);
    // Always OK
    if (!rows.length) return res.json({ ok: true });

    const u = rows[0];
    if (Number(u.is_blocked) === 1) return res.json({ ok: true });

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);

    const ttlMin = Number(RESET_TTL_MIN || 60);
    const expires = new Date(Date.now() + ttlMin * 60 * 1000);

    await pool.query("UPDATE users SET reset_token_hash=?, reset_expires_at=?, reset_sent_at=NOW() WHERE id=?", [
      tokenHash,
      expires,
      u.id,
    ]);

    const link = `${appBaseUrl(req)}/reset.html?token=${token}`;

    if (transporter) {
      const subject = "Velotube – ponastavitev gesla";
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.5">
          <h2>Ponastavitev gesla</h2>
          <p>Klikni na link (velja ${ttlMin} minut):</p>
          <p><a href="${link}">${link}</a></p>
          <p>Če tega nisi zahteval, ignoriraj.</p>
        </div>
      `;
      try {
        await transporter.sendMail({ from: FROM_EMAIL, to: email, subject, html });
      } catch (e) {
        console.error("SMTP SEND FAIL (forgot):", e?.message || e);
      }
    } else {
      console.warn("Forgot requested but transporter is NULL (mail disabled)");
    }

    // staging debug link (keep)
    return res.json({ ok: true, resetUrl: link });
  } catch (e) {
    console.error("FORGOT ERROR:", e?.message || e);
    return res.json({ ok: true });
  }
});

app.post("/api/auth/reset", async (req, res) => {
  const token = String(req.body.token || "").trim();
  const password = String(req.body.password || "");

  if (!token) return res.status(400).json({ error: "Token required" });
  if (!password || password.length < 6) return res.status(400).json({ error: "Password too short" });

  try {
    const tokenHash = sha256Hex(token);
    const [rows] = await pool.query(
      "SELECT id FROM users WHERE reset_token_hash=? AND reset_expires_at IS NOT NULL AND reset_expires_at > NOW() LIMIT 1",
      [tokenHash]
    );
    if (!rows.length) return res.status(400).json({ error: "Invalid or expired token" });

    const id = rows[0].id;
    const password_hash = await bcrypt.hash(password, 10);

    await pool.query(
      "UPDATE users SET password_hash=?, reset_token_hash=NULL, reset_expires_at=NULL, reset_sent_at=NULL WHERE id=?",
      [password_hash, id]
    );

    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: "Reset failed", code: e.code, message: e.message });
  }
});

/* =========================
   VIDEOS (PUBLIC / USER)
========================= */

// list videos with filters + pagination
// /api/videos?public=1
// /api/videos?mine=1 (requires auth)
// /api/videos?private=1 (requires auth) -> shows your private
app.get("/api/videos", async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(24, Math.max(1, Number(req.query.limit || 12)));
  const offset = (page - 1) * limit;
  const q = String(req.query.q || "").trim();

  const isPublic = String(req.query.public || "") === "1";
  const isMine = String(req.query.mine || "") === "1";
  const isPrivate = String(req.query.private || "") === "1";

  let user = null;
  // If mine/private requested, require token
  if (isMine || isPrivate) {
    const h = req.headers.authorization || "";
    if (!h.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });
    try {
      const payload = jwt.verify(h.slice(7).trim(), JWT_SECRET);
      const [rows] = await pool.query("SELECT id, email_verified, is_blocked FROM users WHERE id=? LIMIT 1", [
        Number(payload.id),
      ]);
      if (!rows.length) return res.status(401).json({ error: "User not found" });
      if (Number(rows[0].is_blocked) === 1) return res.status(403).json({ error: "Blocked" });
      user = { id: Number(rows[0].id) };
    } catch {
      return res.status(401).json({ error: "Invalid token" });
    }
  }

  try {
    const where = [];
    const params = [];

    if (isPublic) {
      where.push("v.is_public=1");
    } else if (isMine && user) {
      where.push("v.user_id=?");
      params.push(user.id);
    } else if (isPrivate && user) {
      where.push("v.user_id=? AND v.is_public=0");
      params.push(user.id);
    } else {
      // default "home (all)" = show only public
      where.push("v.is_public=1");
    }

    if (q) {
      where.push("(v.title LIKE ? OR v.description LIKE ?)");
      params.push(`%${q}%`, `%${q}%`);
    }

    const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";

    const [countRows] = await pool.query(`SELECT COUNT(*) AS c FROM videos v ${whereSql}`, params);
    const total = Number(countRows?.[0]?.c || 0);

    const [rows] = await pool.query(
      `
      SELECT v.id, v.user_id, v.title, v.description, v.vimeo_id, v.thumbnail_url, v.is_public, v.created_at,
             u.name AS user_name
      FROM videos v
      LEFT JOIN users u ON u.id=v.user_id
      ${whereSql}
      ORDER BY v.id DESC
      LIMIT ? OFFSET ?
      `,
      [...params, limit, offset]
    );

    return res.json({
      ok: true,
      page,
      limit,
      total,
      has_more: offset + rows.length < total,
      items: rows,
    });
  } catch (e) {
    return res.status(500).json({ error: "Load videos failed", code: e.code, message: e.message });
  }
});

// watch single
app.get("/api/videos/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });

  try {
    const [rows] = await pool.query(
      `
      SELECT v.id, v.user_id, v.title, v.description, v.vimeo_id, v.thumbnail_url, v.is_public, v.created_at,
             u.name AS user_name
      FROM videos v
      LEFT JOIN users u ON u.id=v.user_id
      WHERE v.id=? LIMIT 1
      `,
      [id]
    );
    if (!rows.length) return res.status(404).json({ error: "Not found" });

    // if private video, require auth and owner
    const v = rows[0];
    if (Number(v.is_public) !== 1) {
      // need auth
      const h = req.headers.authorization || "";
      if (!h.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });
      const payload = jwt.verify(h.slice(7).trim(), JWT_SECRET);
      if (Number(payload.id) !== Number(v.user_id)) return res.status(403).json({ error: "Forbidden" });
    }

    return res.json({ ok: true, item: v });
  } catch (e) {
    return res.status(500).json({ error: "Load video failed", code: e.code, message: e.message });
  }
});

/* =========================
   ADMIN VIDEOS
========================= */

// List all videos (admin only)
app.get("/api/admin/videos", auth, requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id, user_id, title, is_public, created_at FROM videos ORDER BY id DESC");
    return res.json({ ok: true, items: rows });
  } catch (e) {
    return res.status(500).json({ error: "Load admin videos failed", code: e.code, message: e.message });
  }
});

// Add video (admin only)
app.post("/api/admin/videos", auth, requireAdmin, async (req, res) => {
  const title = String(req.body.title || "").trim();
  const vimeo_input = String(req.body.vimeo_id || req.body.vimeo || "").trim();
  const vimeo_id = pickVimeoId(vimeo_input);
  const description = req.body.description ? String(req.body.description).trim() : null;
  let thumbnail_url = req.body.thumbnail_url ? String(req.body.thumbnail_url).trim() : null;
  const is_public =
    req.body.is_public === 0 ||
    req.body.is_public === "0" ||
    req.body.is_public === false ||
    req.body.is_public === "false"
      ? 0
      : 1;

  if (!title) return res.status(400).json({ error: "Title required" });
  if (!vimeo_id) return res.status(400).json({ error: "Vimeo id/url required" });

  try {
    if (!thumbnail_url) thumbnail_url = await fetchVimeoThumb(vimeo_input);
    if (!thumbnail_url) thumbnail_url = `https://vumbnail.com/${vimeo_id}.jpg`;

    const [ins] = await pool.query(
      "INSERT INTO videos (user_id,title,description,vimeo_id,thumbnail_url,is_public,created_at) VALUES (?,?,?,?,?,?,NOW())",
      [req.user.id, title, description, vimeo_id, thumbnail_url, is_public]
    );

    return res.json({ ok: true, id: ins.insertId });
  } catch (e) {
    return res.status(500).json({ error: "Add video failed", code: e.code, message: e.message });
  }
});

// Delete video (admin only)
app.delete("/api/admin/videos/:id", auth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });

  try {
    await pool.query("DELETE FROM videos WHERE id=?", [id]);
    return res.json({ ok: true, id });
  } catch (e) {
    return res.status(500).json({ error: "Delete video failed", code: e.code, message: e.message });
  }
});

/* =========================
   ADMIN USERS
========================= */

// list users
app.get("/api/admin/users", auth, requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, email, name, role, email_verified, is_blocked FROM users ORDER BY id DESC"
    );
    return res.json({ ok: true, items: rows });
  } catch (e) {
    return res.status(500).json({ error: "Load users failed", code: e.code, message: e.message });
  }
});

// block/unblock (explicit by body.blocked, fallback toggle)
app.post("/api/admin/users/:id/block", auth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });

  if (id === req.user.id) return res.status(400).json({ error: "You cannot block yourself" });

  try {
    const [rows] = await pool.query("SELECT id, role, is_blocked FROM users WHERE id=? LIMIT 1", [id]);
    if (!rows.length) return res.status(404).json({ error: "User not found" });

    const u = rows[0];

    // optional safety: don't block admins (you can remove this if you want)
    if (String(u.role).toLowerCase() === "admin") {
      return res.status(403).json({ error: "Cannot block admin" });
    }

    let newVal = null;
    if (req.body && typeof req.body.blocked !== "undefined") {
      newVal =
        req.body.blocked === 1 || req.body.blocked === "1" || req.body.blocked === true || req.body.blocked === "true"
          ? 1
          : 0;
    } else {
      newVal = Number(u.is_blocked) === 1 ? 0 : 1;
    }

    await pool.query("UPDATE users SET is_blocked=? WHERE id=?", [newVal, id]);
    return res.json({ ok: true, id, is_blocked: newVal });
  } catch (e) {
    return res.status(500).json({ error: "Block failed", code: e.code, message: e.message });
  }
});

// change role
app.post("/api/admin/users/:id/role", auth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const role = String(req.body.role || "").trim().toLowerCase(); // admin | user
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });
  if (role !== "admin" && role !== "user") return res.status(400).json({ error: "Bad role" });

  if (id === req.user.id && role !== "admin") return res.status(400).json({ error: "Cannot demote yourself" });

  try {
    // prevent demoting last admin
    if (role !== "admin") {
      const [admins] = await pool.query("SELECT COUNT(*) AS c FROM users WHERE role='admin'");
      const adminCount = Number(admins?.[0]?.c || 0);

      const [target] = await pool.query("SELECT role FROM users WHERE id=? LIMIT 1", [id]);
      if (!target.length) return res.status(404).json({ error: "User not found" });

      if (String(target[0].role).toLowerCase() === "admin" && adminCount <= 1) {
        return res.status(400).json({ error: "Cannot demote the last admin" });
      }
    }

    await pool.query("UPDATE users SET role=? WHERE id=?", [role, id]);
    return res.json({ ok: true, id, role });
  } catch (e) {
    return res.status(500).json({ error: "Role update failed", code: e.code, message: e.message });
  }
});

// delete user (also deletes their videos + verify tokens)
app.delete("/api/admin/users/:id", auth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });
  if (id === req.user.id) return res.status(400).json({ error: "You cannot delete yourself" });

  try {
    const [rows] = await pool.query("SELECT role FROM users WHERE id=? LIMIT 1", [id]);
    if (!rows.length) return res.status(404).json({ error: "User not found" });

    // optional safety: never delete admins
    if (String(rows[0].role).toLowerCase() === "admin") {
      return res.status(403).json({ error: "Cannot delete admin" });
    }

    await pool.query("DELETE FROM email_verify_tokens WHERE user_id=?", [id]).catch(() => {});
    await pool.query("DELETE FROM videos WHERE user_id=?", [id]).catch(() => {});
    await pool.query("DELETE FROM users WHERE id=?", [id]);

    return res.json({ ok: true, id });
  } catch (e) {
    return res.status(500).json({ error: "Delete failed", code: e.code, message: e.message });
  }
});

// ADMIN: send reset email by user id (so your admin button works)
app.post("/api/admin/users/:id/reset", auth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id" });

  try {
    const [rows] = await pool.query("SELECT id, email, is_blocked FROM users WHERE id=? LIMIT 1", [id]);
    if (!rows.length) return res.status(404).json({ error: "User not found" });

    const u = rows[0];
    if (!u.email) return res.status(400).json({ error: "User has no email" });
    if (Number(u.is_blocked) === 1) return res.json({ ok: true });

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const ttlMin = Number(RESET_TTL_MIN || 60);
    const expires = new Date(Date.now() + ttlMin * 60 * 1000);

    await pool.query("UPDATE users SET reset_token_hash=?, reset_expires_at=?, reset_sent_at=NOW() WHERE id=?", [
      tokenHash,
      expires,
      u.id,
    ]);

    const link = `${appBaseUrl(req)}/reset.html?token=${token}`;

    if (transporter) {
      const subject = "Velotube – ponastavitev gesla";
      const html = `
        <div style="font-family:Arial,sans-serif;line-height:1.5">
          <h2>Ponastavitev gesla</h2>
          <p>Klikni na link (velja ${ttlMin} minut):</p>
          <p><a href="${link}">${link}</a></p>
          <p>Če tega nisi zahteval, ignoriraj.</p>
        </div>
      `;
      try {
        await transporter.sendMail({ from: FROM_EMAIL, to: u.email, subject, html });
      } catch (e) {
        console.error("SMTP SEND FAIL (admin reset):", e?.message || e);
      }
    } else {
      console.warn("Admin reset requested but transporter is NULL (mail disabled)");
    }

    // ✅ NO debug link in response
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: "Admin reset failed", code: e.code, message: e.message });
  }
});

// ---- listen
const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log("Velotube API listening on", PORT));
