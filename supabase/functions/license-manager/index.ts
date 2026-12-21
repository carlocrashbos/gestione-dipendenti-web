
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const publicKey = Deno.env.get("SUPABASE_ANON_KEY") ??
      Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publicKey || !serviceKey) return json({ error: "SERVER_CONFIGURATION_ERROR" }, 500);

    const auth = req.headers.get("Authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!token) return json({ error: "AUTH_REQUIRED" }, 401);

    const authClient = createClient(url, publicKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await authClient.auth.getUser(token);
    const user = userData.user;
    if (userError || !user?.email || !user.email_confirmed_at) {
      return json({ error: "VALID_VERIFIED_ACCOUNT_REQUIRED" }, 401);
    }

    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const body = await req.json();
    const action = String(body?.action ?? "");
    const deviceId = String(body?.device_id ?? "");

    if (action === "activate") {
      const code = String(body?.license_code ?? "").trim();
      if (code.length < 20 || code.length > 200 ||
          deviceId.length < 8 || deviceId.length > 200) {
        return json({ error: "INVALID_INPUT" }, 400);
      }
      const { data, error } = await admin.rpc("activate_license", {
        p_user_id: user.id,
        p_user_email: user.email,
        p_code_hash: await sha256Hex(code),
        p_device_id: deviceId,
        p_device_label: String(body?.device_label ?? "").slice(0, 100) || null,
      });
      if (error) {
        const known = ["LICENSE_NOT_FOUND", "LICENSE_NOT_ACTIVE",
          "LICENSE_OWNER_MISMATCH", "LICENSE_ALREADY_IN_USE", "INVALID_INPUT"];
        const reason = known.find((item) => error.message.includes(item));
        return json({ error: reason ?? "ACTIVATION_FAILED" }, 403);
      }
      return json(data);
    }

    if (action === "deactivate") {
      if (deviceId.length < 8 || deviceId.length > 200) return json({ error: "INVALID_INPUT" }, 400);
      const { data, error } = await admin.rpc("deactivate_my_license", {
        p_user_id: user.id, p_device_id: deviceId,
      });
      if (error) {
        const reason = error.message.includes("ACTIVE_ASSOCIATION_NOT_FOUND")
          ? "ACTIVE_ASSOCIATION_NOT_FOUND" : "DEACTIVATION_FAILED";
        return json({ error: reason }, 403);
      }
      return json(data);
    }

    if (action === "status") {
      const { data, error } = await admin.rpc("my_license_status", { p_user_id: user.id });
      if (error) return json({ error: "STATUS_LOOKUP_FAILED" }, 403);
      return json(data);
    }

    return json({ error: "UNKNOWN_ACTION" }, 400);
  } catch {
    return json({ error: "INVALID_REQUEST" }, 400);
  }
});
