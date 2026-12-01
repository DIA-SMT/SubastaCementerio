import "server-only";
import { esDireccionLocal } from "@/lib/exportacion/comun";

/**
 * Dónde corre la app:
 *  - local: sin DATABASE_URL. Base PGlite en .local/ y correos en la consola (desarrollo).
 *  - supabase: con DATABASE_URL y NEXT_PUBLIC_SUPABASE_URL. Base, ingreso del panel y fotos
 *    en Supabase (el despliegue anterior; ya no se usa).
 *  - propio: con DATABASE_URL y sin NEXT_PUBLIC_SUPABASE_URL. PostgreSQL propio (el VPS): el
 *    ingreso del panel y las fotos los resuelve la app, igual que en el modo local.
 */
export const plataforma: "local" | "supabase" | "propio" = !process.env.DATABASE_URL
  ? "local"
  : process.env.NEXT_PUBLIC_SUPABASE_URL
    ? "supabase"
    : "propio";

export const modoLocal = plataforma === "local";

/** Sin Supabase (modo local o servidor propio): sesión del panel y fotos propias de la app. */
export const sinSupabase = plataforma !== "supabase";

export const supabase = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  claveAnonima: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
};

/** URL pública del sitio, para correos y códigos QR. */
export const urlSitio = (process.env.NEXT_PUBLIC_URL_SITIO ?? "http://localhost:3000").replace(/\/$/, "");

if (plataforma === "supabase" && !supabase.claveAnonima) {
  throw new Error("Con NEXT_PUBLIC_SUPABASE_URL también hay que definir NEXT_PUBLIC_SUPABASE_ANON_KEY.");
}

export type ProveedorDeCorreo =
  | { tipo: "smtp"; servidor: string; puerto: number; usuario: string; clave: string; remitente: string }
  | { tipo: "resend"; clave: string; remitente: string };

/**
 * Por dónde salen los correos, o null si no hay ninguno configurado:
 *  - smtp: SMTP_USUARIO y SMTP_CLAVE. Por defecto, Gmail (smtp.gmail.com:465) con una contraseña
 *    de aplicación de la cuenta de Google. SMTP_SERVIDOR y SMTP_PUERTO cambian el servidor.
 *    CORREO_REMITENTE es opcional: sin ella, el remitente es la misma cuenta.
 *  - resend: RESEND_API_KEY y CORREO_REMITENTE.
 * Si están las dos, manda SMTP.
 */
export function proveedorDeCorreo(): ProveedorDeCorreo | null {
  const remitente = process.env.CORREO_REMITENTE?.trim();
  const usuario = process.env.SMTP_USUARIO?.trim();
  // Google muestra la contraseña de aplicación en grupos de 4 separados por espacios.
  const claveSmtp = process.env.SMTP_CLAVE?.replace(/\s+/g, "");
  if (usuario && claveSmtp) {
    const puerto = Number.parseInt(process.env.SMTP_PUERTO ?? "", 10);
    return {
      tipo: "smtp",
      servidor: process.env.SMTP_SERVIDOR?.trim() || "smtp.gmail.com",
      puerto: Number.isFinite(puerto) && puerto > 0 ? puerto : 465,
      usuario,
      clave: claveSmtp,
      remitente: remitente || `Subasta solidaria <${usuario}>`,
    };
  }
  const clave = process.env.RESEND_API_KEY?.trim();
  return clave && remitente ? { tipo: "resend", clave, remitente } : null;
}

/**
 * Migue, el asistente con IA (src/lib/migue/). Todo opcional: sin OPENROUTER_API_KEY, Migue
 * contesta con los atajos y el buscador, sin modelo. El tablero de Migues de la Dirección de IA
 * (organizacionDIA) necesita MIGUE_API_KEY y MIGUE_DASHBOARD_URL juntas.
 */
export function proveedorDeModelo() {
  const entero = (valor: string | undefined, porDefecto: number) => {
    const n = Number.parseInt(valor ?? "", 10);
    return Number.isFinite(n) && n > 0 ? n : porDefecto;
  };
  let url = process.env.OPENROUTER_URL?.trim() || "https://openrouter.ai/api/v1/chat/completions";
  // Fuera del modo local, la clave solo viaja cifrada.
  if (!modoLocal && !url.startsWith("https://")) url = "https://openrouter.ai/api/v1/chat/completions";
  const claveTablero = process.env.MIGUE_API_KEY?.trim();
  const urlTablero = process.env.MIGUE_DASHBOARD_URL?.trim().replace(/\/$/, "");
  return {
    clave: process.env.OPENROUTER_API_KEY?.trim() || null,
    modelo: process.env.OPENROUTER_MODEL?.trim() || "openai/gpt-4o-mini",
    url,
    topes: { persona: entero(process.env.MIGUE_TOPE_PERSONA, 20), global: entero(process.env.MIGUE_TOPE_GLOBAL, 300) },
    tablero: claveTablero && urlTablero ? { clave: claveTablero, url: urlTablero } : null,
  };
}

export type FaltaDeConfiguracion = "correo" | "url_sitio" | "cron";

/**
 * Lo que falta configurar fuera del modo local para que los avisos por correo funcionen:
 *  - correo: ni SMTP (SMTP_USUARIO y SMTP_CLAVE) ni Resend. Los avisos quedan pendientes, sin salir.
 *  - url_sitio: NEXT_PUBLIC_URL_SITIO falta o apunta a una dirección local. Los avisos quedan
 *    pendientes (los enlaces no abrirían la obra) y los QR no sirven.
 *  - cron: CRON_SECRET. /api/avisos responde 401 y los avisos que fallan no se reintentan.
 * En modo local no falta nada: los correos se escriben en la consola.
 */
export function faltasDeConfiguracion(): FaltaDeConfiguracion[] {
  if (modoLocal) return [];
  const faltas: FaltaDeConfiguracion[] = [];
  if (!proveedorDeCorreo()) faltas.push("correo");
  if (esDireccionLocal(urlSitio)) faltas.push("url_sitio");
  if (!process.env.CRON_SECRET?.trim()) faltas.push("cron");
  return faltas;
}

const ADVERTENCIAS: Record<FaltaDeConfiguracion, string> = {
  correo:
    "Falta el proveedor de correo (SMTP_USUARIO y SMTP_CLAVE, o RESEND_API_KEY y CORREO_REMITENTE): los avisos por correo quedan pendientes y no se envían hasta configurarlo.",
  url_sitio:
    "NEXT_PUBLIC_URL_SITIO falta o apunta a una dirección local: los avisos por correo quedan pendientes y los QR no abren la obra.",
  cron: "Falta CRON_SECRET: /api/avisos responde 401 y los avisos que fallan no se reintentan.",
};

// Advertencias al arrancar (una vez por proceso). No cortan el arranque: el sitio y el
// ingreso tienen que seguir funcionando aunque el correo esté pendiente.
const global = globalThis as typeof globalThis & { __subastaEntornoRevisado?: boolean };
if (!global.__subastaEntornoRevisado) {
  global.__subastaEntornoRevisado = true;
  for (const falta of faltasDeConfiguracion()) console.warn(`Configuración: ${ADVERTENCIAS[falta]}`);
}
