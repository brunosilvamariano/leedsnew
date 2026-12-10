"use client";
import { useEffect, useRef, useState } from "react";
import type { EventData, LeadData, RecordItem } from "@/lib/crm-types";
import { useRecords, refreshRecords, saveRecord } from "@/lib/records-client";
import {
  buildProspectMessage,
  buildWhatsappUrl,
  getWhatsappTarget,
} from "@/lib/outreach";
import { qualifyCompany } from "@/lib/prospect-qualification";
import { useUser } from "@/components/layout/AppShell";
import { useProspectProfile } from "./ProspectProfile";
import { Modal } from "./Shared";
import { WhatsAppConnection } from "./WhatsAppConnection";

type HistoryEvent = EventData & {
  outreach?: { status?: string; providerId?: string };
};
const historyStatusLabels: Record<string, string> = {
  manual: "envio informado por você",
  sent: "enviado pelo WhatsApp",
  pending: "processando",
  failed: "falha no envio",
  unknown: "resultado incerto",
};
export function WhatsAppComposer({
  row,
  close,
}: {
  row: RecordItem<LeadData>;
  close: () => void;
}) {
  const user = useUser();
  const { profile } = useProspectProfile();
  const leads = useRecords<LeadData>("lead");
  const events = useRecords<HistoryEvent>("event");
  const current = leads.find((item) => item.id === row.id) ?? row;
  const company = current.data;
  const qualification = qualifyCompany(
    company,
    profile,
    leads
      .filter((item) => item.data.stage === "Ganho")
      .map((item) => item.data),
  );
  const [message, setMessage] = useState(() =>
    buildProspectMessage(company, profile, user.name, qualification),
  );
  const [followUp, setFollowUp] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [confirmedManual, setConfirmedManual] = useState(false);
  const manualRequestId = useRef(crypto.randomUUID());
  const apiRequestId = useRef(crypto.randomUUID());
  const [configured, setConfigured] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState("disconnected");
  const [apiStatus, setApiStatus] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [apiAttempted, setApiAttempted] = useState(false);
  const target = getWhatsappTarget(company);
  const href = buildWhatsappUrl(company, message);
  const blocked = Boolean(
    company.doNotContact ||
    ["Ganho", "Perdido"].includes(company.stage) ||
    company.businessStatus?.startsWith("CLOSED_"),
  );
  const history = events
    .filter((item) => item.data.leadId === row.id)
    .sort((a, b) => b.data.date.localeCompare(a.data.date));
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetch("/api/outreach/whatsapp/session", {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (response) => {
          const data = await response.json();
          if (!response.ok) {
            setApiStatus(data.error || "Conexão indisponível para esta conta.");
            return;
          }
          setConfigured(Boolean(data.configured));
          setConnectionStatus(data.status || "disconnected");
        })
        .catch((error) => {
          if (error.name !== "AbortError") setConnectionStatus("error");
        });
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  async function recordManual() {
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: row.id,
          requestId: manualRequestId.current,
          channel: "WhatsApp",
          message,
          ...(followUp ? { followUpAt: new Date(followUp).toISOString() } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Não foi possível registrar.");
      setRecorded(true);
      await refreshRecords();
      setFeedback(
        "Envio manual registrado no histórico." +
          (followUp ? " Retorno adicionado à agenda." : ""),
      );
    } catch (error) {
      setFeedback(
        error instanceof Error
          ? error.message
          : "Falha de conexão. Você pode tentar registrar novamente sem duplicar o contato.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function sendDirect() {
    if (followUp && new Date(followUp).getTime() <= Date.now()) {
      setFeedback("Escolha uma data futura para retomar a conversa.");
      return;
    }
    setBusy(true);
    setFeedback("");
    setApiAttempted(true);
    try {
      const response = await fetch("/api/outreach/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: row.id,
          requestId: apiRequestId.current,
          message,
          ...(followUp ? { followUpAt: new Date(followUp).toISOString() } : {}),
        }),
      });
      const data = await response.json();
      setApiStatus(
        data.error ||
          historyStatusLabels[data.status] ||
          "Resultado incerto; confira a conversa no WhatsApp.",
      );
      if (!response.ok)
        throw new Error(
          data.error ||
            "Não foi possível concluir. Confira o histórico antes de tentar outra mensagem.",
        );
      setFeedback(
        data.status === "sent"
          ? "Mensagem enviada pelo seu WhatsApp. A entrega e a resposta devem ser acompanhadas no WhatsApp."
          : data.error || "Solicitação já registrada. Confira o histórico antes de enviar novamente.",
      );
      if (data.followupError) setFeedback(data.followupError);
    } catch (error) {
      setFeedback(
        error instanceof Error
          ? error.message
          : "Resultado incerto. Confira o histórico; uma falha de conexão não prova que a mensagem não foi enviada.",
      );
    } finally {
      await refreshRecords().catch(() => {});
      setBusy(false);
    }
  }
  return (
    <Modal title={`WhatsApp · ${company.name}`} close={close}>
      <div className="form-stack">
        {blocked && (
          <p role="alert" className="form-message">
            Este lead está fora da fila de prospecção. Revise a situação ou o
            pedido de não receber contato.
          </p>
        )}
        <p>
          <strong>
            {target?.digits
              ? `+${target.digits}`
              : target?.url || "Número não disponível"}
          </strong>
          <br />
          <small className="muted">
            {target?.label ||
              "Edite o lead e informe um WhatsApp com DDI e DDD."}
          </small>
        </p>
        <div className="prospect-qualification">
          <strong>Abordagem sugerida</strong>
          <p>{qualification.angle}</p>
          <small>{qualification.question}</small>
        </div>
        <label>
          Mensagem para revisar
          <textarea
            className="outreach-message"
            maxLength={4000}
            disabled={apiAttempted}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
              setConfirmedManual(false);
              setReviewed(false);
            }}
          />
        </label>
        <small className="muted">
          A sugestão usa informações públicas e hipóteses para validar. Ajuste o
          texto ao cliente antes de abrir a conversa.
        </small>
        <label>
          Quando retomar a conversa? (opcional)
          <input
            type="datetime-local"
            disabled={apiAttempted}
            value={followUp}
            onChange={(event) => setFollowUp(event.target.value)}
          />
        </label>
        <label className="consent-label">
          <input
            type="checkbox"
            checked={reviewed}
            disabled={apiAttempted}
            onChange={(event) => setReviewed(event.target.checked)}
          />{" "}
          Revisei o número do cliente e a mensagem que será enviada
        </label>
        <button
          className="primary"
          disabled={
            busy ||
            blocked ||
            !configured ||
            connectionStatus !== "ready" ||
            !target?.digits ||
            !message.trim() ||
            !reviewed ||
            apiAttempted
          }
          onClick={() => void sendDirect()}
        >
          {busy ? "Enviando…" : "Enviar pelo Bizpeek"}
        </button>
        <small className="muted">
          A mensagem sai pelo WhatsApp conectado. As respostas chegam no seu
          WhatsApp. Envio individual, sem disparo em massa.
        </small>
        {apiAttempted && (
          <p>
            Solicitação registrada. Confira o resultado no histórico abaixo
            antes de preparar outra mensagem.
          </p>
        )}
        <details open={connectionStatus !== "ready"}>
          <summary>Conexão com seu WhatsApp</summary>
          <WhatsAppConnection />
        </details>
        <details>
          <summary>
            Alternativa: abrir a conversa e registrar envio manual
          </summary>
          <div className="row-actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                setMessage(
                  buildProspectMessage(
                    company,
                    profile,
                    user.name,
                    qualification,
                  ),
                );
                setConfirmedManual(false);
              }}
            >
              Refazer sugestão
            </button>
            <button
              className="secondary"
              onClick={() =>
                void navigator.clipboard
                  .writeText(message)
                  .then(() => setFeedback("Mensagem copiada."))
                  .catch(() =>
                    setFeedback(
                      "Não foi possível copiar. Selecione o texto da mensagem.",
                    ),
                  )
              }
            >
              Copiar mensagem
            </button>
            {href && !blocked && message.trim() && (
              <a
                className="primary"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpened(true)}
              >
                Abrir conversa no WhatsApp ↗
              </a>
            )}
          </div>
          <small className="muted">
            Abrir a conversa não envia a mensagem. Revise e toque em enviar no
            WhatsApp.
          </small>
          <label className="consent-label">
            <input
              type="checkbox"
              checked={confirmedManual}
              disabled={recorded}
              onChange={(event) => setConfirmedManual(event.target.checked)}
            />{" "}
            Já enviei esta mensagem no WhatsApp
          </label>
          <button
            className="primary"
            disabled={
              busy ||
              blocked ||
              !opened ||
              !confirmedManual ||
              recorded ||
              apiAttempted ||
              !message.trim()
            }
            onClick={() => void recordManual()}
          >
            {recorded
              ? "Contato registrado"
              : busy
                ? "Processando…"
                : "Registrar envio e retorno"}
          </button>
        </details>
        {apiStatus && <small role="status">{apiStatus}</small>}
        {feedback && (
          <p role="status" className="form-message">
            {feedback}
          </p>
        )}
        <section
          aria-label="Histórico e próximos passos"
          className="outreach-history"
        >
          <h3>Histórico e próximos passos</h3>
          {!history.length && <p>Nenhum contato ou retorno registrado.</p>}
          {history.map((item) => (
            <article key={item.id}>
              <strong>{item.data.title}</strong>
              <small>
                {new Date(item.data.date).toLocaleString("pt-BR")} ·{" "}
                {item.data.outreach
                  ? historyStatusLabels[
                      item.data.outreach.status || "unknown"
                    ] || "Registro de mensagem"
                  : item.data.done
                    ? "Concluído"
                    : "Pendente"}
              </small>
              <p>{item.data.detail}</p>
              {!item.data.done && !item.data.outreach && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await saveRecord(
                        "event",
                        { ...item.data, done: true },
                        item.id,
                      );
                    } catch {
                      setFeedback("Não foi possível concluir o retorno.");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Concluir atividade
                </button>
              )}
            </article>
          ))}
        </section>
      </div>
    </Modal>
  );
}
