"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

export type WhatsAppSession = {
  configured: boolean;
  mode?: "cloud" | "local";
  status: "disconnected" | "qr" | "connecting" | "ready" | "error";
  qrDataUrl?: string;
  account?: string;
  error?: string;
};

const statusLabels: Record<WhatsAppSession["status"], string> = {
  disconnected: "Desconectado",
  qr: "Escaneie o QR Code",
  connecting: "Conectando…",
  ready: "WhatsApp conectado",
  error: "Não foi possível conectar",
};

export function WhatsAppConnection() {
  const [session, setSession] = useState<WhatsAppSession | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const sequence = useRef(0);

  const request = useCallback(
    async (method: "GET" | "POST" | "DELETE" = "GET") => {
      if (method === "GET" && controller.current) return;
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const number = ++sequence.current;
      try {
        const response = await fetch("/api/outreach/whatsapp/session", {
          method,
          cache: "no-store",
          signal: current.signal,
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Não foi possível consultar sua conexão.",
          );
        if (
          typeof data.configured !== "boolean" ||
          typeof data.status !== "string" ||
          !Object.prototype.hasOwnProperty.call(statusLabels, data.status)
        )
          throw new Error(
            "A conexão retornou uma resposta inválida. Tente atualizar o status.",
          );
        if (!mounted.current || number !== sequence.current) return;
        setMessage("");
        setSession({
          configured: data.configured,
          mode: data.mode === "cloud" ? "cloud" : "local",
          status: data.status as WhatsAppSession["status"],
          qrDataUrl:
            typeof data.qrDataUrl === "string" ? data.qrDataUrl : undefined,
          account: typeof data.account === "string" ? data.account : undefined,
          error:
            typeof data.error === "string"
              ? data.error.slice(0, 500)
              : undefined,
        });
        if (method === "DELETE") setConfirmDisconnect(false);
      } catch (error) {
        if (
          current.signal.aborted ||
          !mounted.current ||
          number !== sequence.current
        )
          return;
        setMessage(
          error instanceof Error
            ? error.message.slice(0, 500)
            : "Falha de conexão. Tente novamente.",
        );
      } finally {
        if (mounted.current && number === sequence.current) {
          controller.current = null;
          setBusy(false);
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    mounted.current = true;
    const initialRequest = window.setTimeout(() => void request(), 0);
    return () => {
      window.clearTimeout(initialRequest);
      mounted.current = false;
      controller.current?.abort();
      controller.current = null;
    };
  }, [request]);

  useEffect(() => {
    if (busy || (session?.status !== "qr" && session?.status !== "connecting"))
      return;
    const timer = window.setInterval(() => void request(), 3000);
    return () => window.clearInterval(timer);
  }, [session?.status, busy, request]);

  const qr = session?.qrDataUrl;
  const validQr =
    typeof qr === "string" &&
    qr.length <= 1_000_000 &&
    /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qr);
  const connected = session?.status === "ready";
  const activeSession =
    connected || session?.status === "qr" || session?.status === "connecting";

  return (
    <section
      className="panel whatsapp-connection"
      aria-label="Conexão do WhatsApp"
    >
      <div className="panel-heading">
        <div>
          <h2>Seu WhatsApp no Bizpeek</h2>
          <p>
            Conecte pelo QR Code para enviar mensagens individuais aos seus
            leads.
          </p>
        </div>
        <span className="status-badge" role="status" aria-live="polite">
          {loading
            ? "Consultando conexão…"
            : session
              ? statusLabels[session.status]
              : "Conexão indisponível"}
        </span>
      </div>
      {session?.configured === false && (
        <p>
          A conexão do WhatsApp ainda precisa ser configurada no ambiente deste
          Bizpeek.
        </p>
      )}
      {session?.mode === "cloud" && (
        <p>
          Conexão online: o serviço funciona na nuvem e guarda sua sessão de
          forma criptografada. Você pode fechar o computador depois de conectar.
        </p>
      )}
      {connected && (
        <p>
          Conta conectada{session.account ? `: ${session.account}` : ""}. As
          respostas continuam no seu WhatsApp.
        </p>
      )}
      {session?.status === "qr" && (
        <div className="whatsapp-qr">
          {validQr ? (
            <Image
              src={qr}
              alt="QR Code para conectar seu WhatsApp ao Bizpeek"
              width={256}
              height={256}
              unoptimized
            />
          ) : (
            <p>Preparando QR Code…</p>
          )}
          <p>
            No WhatsApp do celular, abra{" "}
            <strong>Aparelhos conectados → Conectar um aparelho</strong> e
            escaneie este código. A tela atualiza automaticamente.
          </p>
        </div>
      )}
      {session?.status === "connecting" && (
        <p>
          Aguarde enquanto o WhatsApp conclui a conexão. Você pode continuar com
          esta tela aberta.
        </p>
      )}
      {(message || session?.error) && (
        <p role="alert">{message || session?.error}</p>
      )}
      <div className="form-actions">
        {!activeSession && (
          <button
            type="button"
            className="primary"
            disabled={busy || loading || !session?.configured}
            onClick={() => {
              setBusy(true);
              setMessage("");
              void request("POST");
            }}
          >
            {busy ? "Conectando…" : "Conectar WhatsApp"}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void request()}
        >
          Atualizar status
        </button>
        {activeSession && !confirmDisconnect && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => setConfirmDisconnect(true)}
          >
            Desconectar
          </button>
        )}
      </div>
      {confirmDisconnect && (
        <div
          className="form-stack"
          role="group"
          aria-label="Confirmar desconexão"
        >
          <p>
            Desconectar este WhatsApp do Bizpeek? Você precisará escanear outro
            QR Code para conectar novamente.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setConfirmDisconnect(false)}
            >
              Manter conectado
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setMessage("");
                void request("DELETE");
              }}
            >
              {busy ? "Desconectando…" : "Confirmar desconexão"}
            </button>
          </div>
        </div>
      )}
      <small className="muted">
        As conversas e respostas ficam no seu WhatsApp. O histórico do Bizpeek
        registra os envios realizados pelo sistema.
      </small>
    </section>
  );
}
