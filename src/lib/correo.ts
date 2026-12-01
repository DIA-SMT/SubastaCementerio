import "server-only";
import crypto from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { modoLocal, proveedorDeCorreo, type ProveedorDeCorreo } from "@/lib/entorno";

type Correo = {
  para: string;
  asunto: string;
  texto: string;
  /**
   * Identifica el envío ante Resend (encabezado Idempotency-Key, vale 24 horas): si el mismo
   * correo se vuelve a mandar con la misma clave, Resend no lo envía de nuevo. Por SMTP no hay
   * equivalente: la reserva de public.avisos_para_enviar evita los envíos dobles.
   */
  idempotencia?: string;
};

/** Saca las direcciones de correo de un texto (para logs y mensajes de error). */
export function sinCorreos(texto: string) {
  return texto.replace(/[^\s"'<>(),;:@]+@[^\s"'<>(),;:@]+/g, "<correo>");
}

/**
 * Envía un correo por SMTP (Gmail con contraseña de aplicación) o por Resend, según lo que esté
 * configurado (ver proveedorDeCorreo). En modo local, sin proveedor, lo escribe en la consola.
 * Fuera del modo local, sin proveedor, falla sin escribir ningún dato personal: quien llama
 * decide qué hacer (los avisos quedan pendientes).
 */
export async function enviarCorreo(correo: Correo) {
  const proveedor = proveedorDeCorreo();
  if (!proveedor) {
    if (!modoLocal) throw new Error("Falta configurar el proveedor de correo (SMTP o Resend).");
    console.info(`[correo sin enviar] Para: ${correo.para}\nAsunto: ${correo.asunto}\n\n${correo.texto}\n`);
    return;
  }
  if (proveedor.tipo === "smtp") return enviarPorSmtp(proveedor, correo);
  return enviarPorResend(proveedor, correo);
}

type Smtp = Extract<ProveedorDeCorreo, { tipo: "smtp" }>;
type Resend = Extract<ProveedorDeCorreo, { tipo: "resend" }>;

// Una conexión reutilizable por configuración: los avisos salen de a varios y Gmail limita los
// inicios de sesión seguidos.
const global = globalThis as typeof globalThis & {
  __subastaSmtp?: { firma: string; transporte: Transporter };
};

function transporteSmtp(smtp: Smtp) {
  const huella = crypto.createHash("sha256").update(smtp.clave).digest("hex");
  const firma = `${smtp.servidor}:${smtp.puerto}:${smtp.usuario}:${huella}`;
  if (global.__subastaSmtp?.firma !== firma) {
    global.__subastaSmtp?.transporte.close();
    const transporte = nodemailer.createTransport({
      host: smtp.servidor,
      port: smtp.puerto,
      // 465: TLS desde el principio. Otro puerto (587): STARTTLS obligatorio. La clave nunca
      // viaja sin cifrar.
      secure: smtp.puerto === 465,
      requireTLS: smtp.puerto !== 465,
      auth: { user: smtp.usuario, pass: smtp.clave },
      pool: true,
      maxConnections: 2,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    global.__subastaSmtp = { firma, transporte };
  }
  return global.__subastaSmtp.transporte;
}

async function enviarPorSmtp(smtp: Smtp, { para, asunto, texto }: Correo) {
  try {
    await transporteSmtp(smtp).sendMail({ from: smtp.remitente, to: para, subject: asunto, text: texto });
  } catch (error) {
    const e = error as { responseCode?: number; message?: string };
    const detalle = sinCorreos(String(e.message ?? error)).slice(0, 300);
    const codigo = e.responseCode ? ` (${e.responseCode})` : "";
    throw new Error(`El servidor de correo (SMTP) rechazó el envío${codigo}: ${detalle}`);
  }
}

async function enviarPorResend(proveedor: Resend, { para, asunto, texto, idempotencia }: Correo) {
  const cuerpo = JSON.stringify({ from: proveedor.remitente, to: [para], subject: asunto, text: texto });
  const encabezados: Record<string, string> = {
    Authorization: `Bearer ${proveedor.clave}`,
    "Content-Type": "application/json",
  };
  if (idempotencia) {
    // Resend rechaza (409) la misma clave con otro contenido: si los datos del correo cambiaron
    // entre un intento y otro, la clave también cambia.
    const huella = crypto.createHash("sha256").update(cuerpo).digest("hex").slice(0, 16);
    encabezados["Idempotency-Key"] = `${idempotencia}-${huella}`;
  }
  const respuesta = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: encabezados,
    body: cuerpo,
    signal: AbortSignal.timeout(15_000),
  });
  if (!respuesta.ok) {
    const detalle = sinCorreos(await respuesta.text().catch(() => "")).slice(0, 300);
    throw new Error(`Resend respondió ${respuesta.status}: ${detalle}`);
  }
}
