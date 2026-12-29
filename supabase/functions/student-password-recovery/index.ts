import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const allowedOrigins = (Deno.env.get("STUDENT_RESET_ALLOWED_ORIGINS") ||
  "https://albayaninstitute.netlify.app")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

function corsHeaders(origin: string | null) {
  const allowed = origin && allowedOrigins.includes(origin)
    ? origin
    : "https://albayaninstitute.netlify.app";

  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders(origin),
  });
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function escapeHtml(value: string) {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (char) => replacements[char] || char);
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 204, headers: corsHeaders(origin) });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, origin);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SERVICE_ROLE_KEY");
    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    const resetPepper = Deno.env.get("STUDENT_RESET_PEPPER");
    const fromAddress = Deno.env.get("STUDENT_RESET_FROM") || "onboarding@resend.dev";

    if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !resetPepper || resetPepper.length < 32) {
      console.error("Student password recovery is missing required server secrets.");
      return json({ error: "Password recovery is temporarily unavailable." }, 503, origin);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    let body: { action?: string; email?: string; code?: string; password?: string };
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid request." }, 400, origin);
    }

    const action = body.action;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Enter a valid email address." }, 400, origin);
    }

    const emailHash = await sha256(email);

    if (action === "request") {
      // The response is identical whether the account exists or not.
      const generic = {
        success: true,
        message: "If an active student account matches that email, a verification code will be sent.",
      };

      const { data: students, error: studentError } = await admin.rpc(
        "lookup_student_password_recovery_target",
        { p_email: email }
      );

      if (studentError) {
        console.error("Student recovery lookup failed:", studentError.message);
        return json(generic, 200, origin);
      }

      const student = Array.isArray(students) ? students[0] : null;
      if (!student) return json(generic, 200, origin);

      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const { count, error: rateError } = await admin
        .from("student_password_reset_codes")
        .select("id", { count: "exact", head: true })
        .eq("email_hash", emailHash)
        .gte("created_at", oneHourAgo);

      if (rateError || (count ?? 0) >= 3) {
        if (rateError) console.error("Student recovery rate check failed:", rateError.message);
        return json(generic, 200, origin);
      }

      const random = new Uint32Array(1);
      crypto.getRandomValues(random);
      const code = String(random[0] % 100000000).padStart(8, "0");
      const codeHash = await sha256(code + ":" + resetPepper);
      const now = Date.now();

      // Expire any earlier unconsumed code before creating a new one.
      await admin
        .from("student_password_reset_codes")
        .update({ consumed_at: new Date().toISOString() })
        .eq("email_hash", emailHash)
        .is("consumed_at", null);

      const { error: insertError } = await admin
        .from("student_password_reset_codes")
        .insert({
          matric_number: student.matric_number,
          email_hash: emailHash,
          code_hash: codeHash,
          expires_at: new Date(now + 10 * 60 * 1000).toISOString(),
          attempts: 0,
        });

      if (insertError) {
        console.error("Student recovery code creation failed:", insertError.message);
        return json(generic, 200, origin);
      }

      const name = escapeHtml(String(student.fullname || "Student"));
      const emailResponse = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: student.email,
          subject: "Al-Bayan student password reset code",
          html: `
            <div style="font-family:Arial,sans-serif;line-height:1.6;color:#243047;max-width:560px;margin:auto">
              <h2>Assalamu Alaikum ${name},</h2>
              <p>We received a request to reset the password for your Al-Bayan student account.</p>
              <p style="font-size:28px;font-weight:700;letter-spacing:6px;padding:14px 18px;background:#f3f5f8;display:inline-block">${code}</p>
              <p>This code expires in 10 minutes and can be tried up to five times.</p>
              <p>If you did not request this change, you can safely ignore this email. Your password will remain unchanged.</p>
              <p>Al-Bayan Arabic Institute Administration</p>
            </div>`,
        }),
      });

      if (!emailResponse.ok) {
        console.error("Resend rejected student recovery email:", await emailResponse.text());
        await admin
          .from("student_password_reset_codes")
          .update({ consumed_at: new Date().toISOString() })
          .eq("email_hash", emailHash)
          .is("consumed_at", null);
      }

      return json(generic, 200, origin);
    }

    if (action === "verify") {
      const code = typeof body.code === "string" ? body.code.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (!/^\d{8}$/.test(code)) {
        return json({ error: "Enter the 8-digit code from your email." }, 400, origin);
      }
      if (password.length < 6 || password.length > 1024) {
        return json({ error: "Password must be at least 6 characters." }, 400, origin);
      }

      const codeHash = await sha256(code + ":" + resetPepper);
      const { data, error } = await admin.rpc("consume_student_password_reset_code", {
        p_email_hash: emailHash,
        p_code_hash: codeHash,
        p_new_password: password,
      });

      if (error) {
        console.error("Student password reset verification failed:", error.message);
        return json({ error: "Unable to reset the password right now. Please try again." }, 500, origin);
      }

      if (data !== true) {
        return json({ error: "The code is invalid, expired, or has already been used." }, 400, origin);
      }

      return json({ success: true }, 200, origin);
    }

    return json({ error: "Invalid recovery action." }, 400, origin);
  } catch (error) {
    console.error("Student password recovery error:", error);
    return json({ error: "Password recovery is temporarily unavailable." }, 500, origin);
  }
});
