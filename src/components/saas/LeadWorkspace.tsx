"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  stages,
  type LeadData,
  type RecordItem,
  type EventData,
} from "@/lib/crm-types";
import {
  useRecords,
  saveRecord,
  removeRecord,
  refreshRecords,
} from "@/lib/records-client";
import { Empty, Heading, Modal, money } from "./Shared";
import { DealPayments, PaymentSummary } from "./DealPayments";
import { paymentTotals, reais } from "@/lib/payment-plan";
import { dateKey } from "@/lib/calendar-dates";
import { qualifyCompany } from "@/lib/prospect-qualification";
import { useProspectProfile } from "./ProspectProfile";
import { WhatsAppComposer } from "./WhatsAppComposer";

function outreachBlocked(lead: LeadData) {
  return Boolean(
    lead.doNotContact ||
    lead.stage === "Ganho" ||
    lead.stage === "Perdido" ||
    lead.businessStatus === "CLOSED_PERMANENTLY" ||
    lead.businessStatus === "CLOSED_TEMPORARILY",
  );
}
function dateLabel(value: string) {
  return new Date(value).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LeadWorkspace({ pipeline = false }: { pipeline?: boolean }) {
  const leads = useRecords<LeadData>("lead");
  const events = useRecords<EventData>("event");
  const { profile } = useProspectProfile();
  const [messageRow, setMessageRow] = useState<RecordItem<LeadData> | null>(
    null,
  );
  const [queue, setQueue] = useState("Todos");
  const [sort, setSort] = useState("priority");
  const [contactBusy, setContactBusy] = useState<string | null>(null);
  const closeMessage = useCallback(() => setMessageRow(null), []);
  const wonClients = useMemo(
    () =>
      leads.filter((row) => row.data.stage === "Ganho").map((row) => row.data),
    [leads],
  );
  const qualifications = useMemo(
    () =>
      new Map(
        leads.map((row) => [
          row.id,
          qualifyCompany(row.data, profile, wonClients),
        ]),
      ),
    [leads, profile, wonClients],
  );
  const nextEvents = useMemo(() => {
    const next = new Map<string, RecordItem<EventData>>();
    for (const event of events) {
      if (event.data.done || event.data.outreach || !event.data.leadId)
        continue;
      const current = next.get(event.data.leadId);
      if (!current || event.data.date < current.data.date)
        next.set(event.data.leadId, event);
    }
    return next;
  }, [events]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const isDue = (row: RecordItem<LeadData>) =>
    !outreachBlocked(row.data) &&
    Boolean(
      nextEvents.get(row.id) &&
      new Date(nextEvents.get(row.id)!.data.date).getTime() <= now,
    );
  const freshCount = leads.filter(
    (row) =>
      !outreachBlocked(row.data) &&
      (row.data.stage || "Novo") === "Novo" &&
      !row.data.contactAt,
  ).length;
  const dueCount = leads.filter(isDue).length;
  const [query, setQuery] = useState(""),
    [paymentRow, setPaymentRow] = useState<RecordItem<LeadData> | null>(null),
    [stage, setStage] = useState("Todos"),
    [edit, setEdit] = useState<RecordItem<LeadData> | "new" | null>(null),
    [busy, setBusy] = useState(false);
  const close = useCallback(() => setEdit(null), []);
  const closePayments = useCallback(() => setPaymentRow(null), []);
  const financial = leads.reduce(
    (sum, row) => {
      if (!row.data.paymentPlan) return sum;
      const totals = paymentTotals(row.data.paymentPlan, dateKey(new Date()));
      return {
        received: sum.received + totals.received,
        remaining: sum.remaining + totals.remaining,
        overdue: sum.overdue + totals.overdue,
      };
    },
    { received: 0, remaining: 0, overdue: 0 },
  );
  const filtered = leads
    .filter((row) => {
      const matches =
        `${row.data.name} ${row.data.email || ""} ${row.data.niche} ${row.data.city} ${row.data.decisionMaker || ""}`
          .toLowerCase()
          .includes(query.toLowerCase());
      if (
        !matches ||
        (stage !== "Todos" && (row.data.stage || "Novo") !== stage)
      )
        return false;
      if (queue === "Retornos pendentes") return isDue(row);
      if (queue === "Novos contatos")
        return (
          !outreachBlocked(row.data) &&
          (row.data.stage || "Novo") === "Novo" &&
          !row.data.contactAt
        );
      if (queue === "Alta prioridade")
        return (
          !outreachBlocked(row.data) &&
          qualifications.get(row.id)?.priority === "Alta"
        );
      if (queue === "Não contatar") return Boolean(row.data.doNotContact);
      return true;
    })
    .sort((a, b) => {
      if (sort === "name")
        return a.data.name.localeCompare(b.data.name, "pt-BR");
      if (sort === "next")
        return (nextEvents.get(a.id)?.data.date || "9999").localeCompare(
          nextEvents.get(b.id)?.data.date || "9999",
        );
      return (
        Number(outreachBlocked(a.data)) - Number(outreachBlocked(b.data)) ||
        (qualifications.get(b.id)?.score || 0) -
          (qualifications.get(a.id)?.score || 0)
      );
    });
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const f = new FormData(e.currentTarget),
      old = edit && edit !== "new" ? edit : null;
    const name = String(f.get("name"));
    const data = {
      id: old?.data.id || crypto.randomUUID(),
      initials: name
        .split(" ")
        .map((n) => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase(),
      legalName: "",
      document: "",
      neighborhood: "",
      address: "",
      score: 0,
      status: "Baixo potencial",
      updatedAt: new Date().toISOString(),
      source: "Cadastro manual",
      reasons: [],
      ...old?.data,
      name,
      niche: String(f.get("niche")),
      city: String(f.get("city")),
      state: String(f.get("state")),
      email: String(f.get("email")),
      phone: String(f.get("phone")),
      website: String(f.get("website") || "").trim(),
      ...(old &&
      String(f.get("website") || "").trim() !== (old.data.website || "")
        ? {
            websiteStatus: undefined,
            websiteHealth: undefined,
            websiteIssues: undefined,
            websiteNote: undefined,
            instagramChecked: false,
            whatsappChecked: false,
          }
        : {}),
      whatsapp: String(f.get("whatsapp") || "").trim(),
      countryCode: String(f.get("countryCode") || "BR")
        .trim()
        .toUpperCase(),
      decisionMaker: String(f.get("decisionMaker") || "").trim(),
      confirmedNeed: String(f.get("confirmedNeed") || "").trim(),
      budget: String(f.get("budget") || "").trim(),
      timing: String(f.get("timing") || "").trim(),
      lossReason: String(f.get("lossReason") || "").trim(),
      doNotContact: f.get("doNotContact") === "on",
      stage: String(f.get("stage")),
      value: Number(f.get("value")),
      description: String(f.get("description")),
    };
    try {
      await saveRecord("lead", data, old?.id);
      close();
    } catch {
    } finally {
      setBusy(false);
    }
  }
  const changeStage = (row: RecordItem<LeadData>, value: string) =>
    void saveRecord("lead", { ...row.data, stage: value }, row.id).catch(
      () => {},
    );
  async function contact(row: RecordItem<LeadData>) {
    if (contactBusy || outreachBlocked(row.data)) return;
    setContactBusy(row.id);
    try {
      const response = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: row.id,
          requestId: crypto.randomUUID(),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      await refreshRecords();
    } catch (error) {
      window.dispatchEvent(
        new CustomEvent("bizpeek:message", {
          detail:
            error instanceof Error
              ? error.message
              : "Não foi possível registrar o contato.",
        }),
      );
    } finally {
      setContactBusy(null);
    }
  }
  return (
    <>
      <Heading
        title={
          pipeline
            ? "Cada oportunidade, um próximo passo."
            : "Relacionamentos que fazem acontecer."
        }
        text={
          pipeline
            ? "Acompanhe o caminho entre a primeira conversa e a próxima conquista."
            : "Priorize oportunidades para sites, landing pages, sistemas e catálogos e acompanhe cada conversa."
        }
      >
        <Link className="secondary" href="/explorar">
          Explorar empresas ↗
        </Link>
        <button className="primary" onClick={() => setEdit("new")}>
          ＋ Novo lead
        </button>
      </Heading>
      {pipeline && (
        <section
          className="payment-totals pipeline-totals"
          aria-label="Resumo de pagamentos"
        >
          <div>
            <small>💚 Recebido dos clientes</small>
            <strong>{reais(financial.received)}</strong>
          </div>
          <div>
            <small>💜 Total a receber</small>
            <strong>{reais(financial.remaining)}</strong>
          </div>
          <div>
            <small>🧡 Parcelas em atraso</small>
            <strong>{reais(financial.overdue)}</strong>
          </div>
          <p>
            Marque um negócio como Ganho e abra Pagamentos para registrar o
            acordo.
          </p>
        </section>
      )}
      <section className="prospect-summary" aria-label="Sua fila de prospecção">
        <button
          type="button"
          className={queue === "Novos contatos" ? "active" : ""}
          onClick={() =>
            setQueue(queue === "Novos contatos" ? "Todos" : "Novos contatos")
          }
        >
          <strong>{freshCount}</strong>
          <span>Novos contatos</span>
        </button>
        <button
          type="button"
          className={queue === "Retornos pendentes" ? "active" : ""}
          onClick={() =>
            setQueue(
              queue === "Retornos pendentes" ? "Todos" : "Retornos pendentes",
            )
          }
        >
          <strong>{dueCount}</strong>
          <span>Retornos pendentes</span>
        </button>
        <div>
          <strong>{wonClients.length}</strong>
          <span>Clientes conquistados</span>
          <small>Usados como referência de perfil</small>
        </div>
      </section>
      <div className="toolbar">
        <input
          aria-label="Buscar leads"
          placeholder="⌕  Buscar empresa, segmento, cidade ou decisor..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="tabs">
          {["Todos", ...stages].map((s) => (
            <button
              key={s}
              className={stage === s ? "active" : ""}
              onClick={() => setStage(s)}
            >
              {s}
            </button>
          ))}
        </div>
      </div>
      <div className="toolbar prospect-filters">
        <label>
          Fila de trabalho
          <select
            value={queue}
            onChange={(event) => setQueue(event.target.value)}
          >
            {[
              "Todos",
              "Novos contatos",
              "Retornos pendentes",
              "Alta prioridade",
              "Não contatar",
            ].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label>
          Ordenar por
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            <option value="priority">Prioridade comercial</option>
            <option value="next">Próximo retorno</option>
            <option value="name">Nome</option>
          </select>
        </label>
        <span className="muted">
          Prioridade organiza a abordagem; não é probabilidade de venda.
        </span>
      </div>
      {!leads.length ? (
        <Empty
          title="Sua próxima conexão começa aqui"
          text="Cadastre seu primeiro lead ou descubra novas empresas na área Explorar."
        >
          <button className="primary" onClick={() => setEdit("new")}>
            Criar primeiro lead
          </button>
        </Empty>
      ) : !filtered.length ? (
        <Empty
          title="Nenhum lead nesta fila"
          text="Ajuste a busca ou os filtros para ver outras oportunidades."
        >
          <button
            className="secondary"
            onClick={() => {
              setQuery("");
              setQueue("Todos");
              setStage("Todos");
            }}
          >
            Limpar filtros
          </button>
        </Empty>
      ) : pipeline ? (
        <div className="board">
          {stages.map((s) => (
            <section className="board-column" key={s}>
              <div className="board-title">
                {s}
                <b>
                  {
                    filtered.filter((r) => (r.data.stage || "Novo") === s)
                      .length
                  }
                </b>
              </div>
              {filtered
                .filter((r) => (r.data.stage || "Novo") === s)
                .map((row) => (
                  <article className="kanban-card" key={row.id}>
                    <span className="company-avatar">{row.data.initials}</span>
                    <button
                      style={{
                        border: 0,
                        background: "none",
                        padding: 0,
                        textAlign: "left",
                      }}
                      onClick={() => setEdit(row)}
                    >
                      <strong>{row.data.name}</strong>
                    </button>
                    <p>
                      {row.data.niche || "Sem segmento"} ·{" "}
                      {row.data.city || "Sem cidade"}
                    </p>
                    <span
                      className="priority-badge"
                      data-priority={
                        outreachBlocked(row.data)
                          ? "Não abordar"
                          : qualifications.get(row.id)?.priority
                      }
                    >
                      {outreachBlocked(row.data)
                        ? "Não abordar"
                        : `Prioridade ${qualifications.get(row.id)?.priority || "Baixa"}`}{" "}
                      · {qualifications.get(row.id)?.score || 0}/100
                    </span>
                    {nextEvents.has(row.id) && (
                      <small
                        className={
                          isDue(row) ? "follow-up overdue" : "follow-up"
                        }
                      >
                        Retorno: {dateLabel(nextEvents.get(row.id)!.data.date)}
                      </small>
                    )}
                    <button
                      className="secondary"
                      onClick={() => setMessageRow(row)}
                    >
                      WhatsApp e histórico
                    </button>
                    <span className="kanban-value">
                      {row.data.paymentPlan
                        ? reais(row.data.paymentPlan.totalCents)
                        : money(row.data.value || 0)}
                    </span>
                    {row.data.paymentPlan && (
                      <PaymentSummary plan={row.data.paymentPlan} />
                    )}
                    {(row.data.stage === "Ganho" || row.data.paymentPlan) && (
                      <button
                        className="secondary"
                        onClick={() => setPaymentRow(row)}
                      >
                        💰 Pagamentos
                      </button>
                    )}
                    <select
                      aria-label={`Etapa de ${row.data.name}`}
                      value={row.data.stage || "Novo"}
                      onChange={(e) => changeStage(row, e.target.value)}
                    >
                      {stages.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </article>
                ))}
            </section>
          ))}
        </div>
      ) : (
        <section className="panel">
          <div className="panel-heading">
            <h2>
              Minha base de leads{" "}
              <span className="chip">{filtered.length}</span>
            </h2>
            <span className="muted">Salvos no seu workspace</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>EMPRESA / CONTATO</th>
                  <th>ETAPA</th>
                  <th>VALOR POTENCIAL</th>
                  <th>PRIORIDADE</th>
                  <th>CONTATO / RETORNO</th>
                  <th>AÇÕES</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <div className="lead-identity">
                        <span className="company-avatar">
                          {row.data.initials}
                        </span>
                        <div>
                          <strong>{row.data.name}</strong>
                          <small>
                            {row.data.email ||
                              row.data.phone ||
                              `${row.data.niche} · ${row.data.city}`}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span
                        className="status-badge"
                        data-stage={row.data.stage}
                      >
                        {row.data.stage || "Novo"}
                      </span>
                    </td>
                    <td>{money(row.data.value || 0)}</td>
                    <td>
                      <span
                        className="priority-badge"
                        data-priority={
                          outreachBlocked(row.data)
                            ? "Não abordar"
                            : qualifications.get(row.id)?.priority
                        }
                      >
                        {outreachBlocked(row.data)
                          ? "Não abordar"
                          : qualifications.get(row.id)?.priority}{" "}
                        · {qualifications.get(row.id)?.score || 0}/100
                      </span>
                      {row.data.confirmedNeed && (
                        <small className="qualification-note">
                          {row.data.confirmedNeed}
                        </small>
                      )}
                    </td>
                    <td>
                      {row.data.contactAt
                        ? new Date(row.data.contactAt).toLocaleDateString(
                            "pt-BR",
                          )
                        : "Ainda não contatado"}
                      {nextEvents.has(row.id) && (
                        <small
                          className={
                            isDue(row) ? "follow-up overdue" : "follow-up"
                          }
                        >
                          Retorno:{" "}
                          {dateLabel(nextEvents.get(row.id)!.data.date)}
                        </small>
                      )}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button onClick={() => setEdit(row)}>Editar</button>
                        {(row.data.stage === "Ganho" ||
                          row.data.paymentPlan) && (
                          <button onClick={() => setPaymentRow(row)}>
                            Pagamentos
                          </button>
                        )}
                        <button onClick={() => setMessageRow(row)}>
                          WhatsApp e histórico
                        </button>
                        <button
                          disabled={
                            Boolean(contactBusy) || outreachBlocked(row.data)
                          }
                          onClick={() => void contact(row)}
                        >
                          {contactBusy === row.id
                            ? "Registrando…"
                            : "Contatei hoje"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!filtered.length && (
              <div className="empty-inline">
                Nenhum lead corresponde aos filtros.
              </div>
            )}
          </div>
        </section>
      )}
      {messageRow && (
        <WhatsAppComposer
          key={messageRow.id}
          row={leads.find((lead) => lead.id === messageRow.id) || messageRow}
          close={closeMessage}
        />
      )}
      {paymentRow && (
        <DealPayments
          key={paymentRow.id}
          row={paymentRow}
          close={closePayments}
        />
      )}
      {edit && (
        <Modal
          title={edit === "new" ? "Uma nova oportunidade" : "Detalhes do lead"}
          close={close}
        >
          <form className="form-stack" onSubmit={submit}>
            <label>
              Empresa ou contato
              <input
                name="name"
                required
                maxLength={200}
                defaultValue={edit === "new" ? "" : edit.data.name}
              />
            </label>
            <div className="form-grid">
              <label>
                Segmento
                <input
                  name="niche"
                  defaultValue={edit === "new" ? "" : edit.data.niche}
                />
              </label>
              <label>
                E-mail
                <input
                  name="email"
                  type="email"
                  defaultValue={edit === "new" ? "" : edit.data.email}
                />
              </label>
              <label>
                Telefone
                <input
                  name="phone"
                  defaultValue={edit === "new" ? "" : edit.data.phone}
                />
              </label>
              <label>
                WhatsApp confirmado
                <input
                  name="whatsapp"
                  maxLength={100}
                  placeholder="+55 11 99999-9999"
                  defaultValue={edit === "new" ? "" : edit.data.whatsapp}
                />
                <small className="muted">
                  Use código do país e DDD. Preencha se confirmou que o número
                  usa WhatsApp.
                </small>
              </label>
              <label>
                Site
                <input
                  name="website"
                  maxLength={2000}
                  placeholder="https://empresa.com.br"
                  defaultValue={edit === "new" ? "" : edit.data.website}
                />
              </label>
              <label>
                Código do país
                <input
                  name="countryCode"
                  minLength={2}
                  maxLength={2}
                  pattern="[A-Za-z]{2}"
                  required
                  placeholder="BR"
                  defaultValue={
                    edit === "new" ? "BR" : edit.data.countryCode || "BR"
                  }
                />
                <small className="muted">
                  BR, PT, US… Confira antes de abrir números sem código
                  internacional.
                </small>
              </label>
              <label>
                Cidade
                <input
                  name="city"
                  defaultValue={edit === "new" ? "" : edit.data.city}
                />
              </label>
              <label>
                Estado
                <input
                  name="state"
                  defaultValue={edit === "new" ? "" : edit.data.state}
                />
              </label>
              <label>
                Valor potencial (R$)
                <input
                  name="value"
                  readOnly={edit !== "new" && Boolean(edit.data.paymentPlan)}
                  type="number"
                  min="0"
                  step="0.01"
                  defaultValue={edit === "new" ? 0 : edit.data.value || 0}
                />
              </label>
            </div>
            <label>
              Etapa
              <select
                name="stage"
                defaultValue={
                  edit === "new" ? "Novo" : edit.data.stage || "Novo"
                }
              >
                {stages.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <fieldset className="qualification-fields">
              <legend>Qualificação comercial</legend>
              <p className="muted">
                Registre o que foi confirmado na conversa. Dados públicos não
                comprovam orçamento nem intenção de compra.
              </p>
              <div className="form-grid">
                <label>
                  Decisor / responsável
                  <input
                    name="decisionMaker"
                    maxLength={200}
                    defaultValue={edit === "new" ? "" : edit.data.decisionMaker}
                  />
                </label>
                <label>
                  Orçamento informado
                  <input
                    name="budget"
                    maxLength={300}
                    placeholder="Ainda não conversamos"
                    defaultValue={edit === "new" ? "" : edit.data.budget}
                  />
                </label>
                <label>
                  Prazo / momento da compra
                  <input
                    name="timing"
                    maxLength={300}
                    defaultValue={edit === "new" ? "" : edit.data.timing}
                  />
                </label>
                <label>
                  Motivo da perda, se houver
                  <input
                    name="lossReason"
                    maxLength={500}
                    defaultValue={edit === "new" ? "" : edit.data.lossReason}
                  />
                </label>
              </div>
              <label>
                Necessidade confirmada
                <textarea
                  name="confirmedNeed"
                  maxLength={2000}
                  placeholder="Ex.: recebe pedidos por WhatsApp e quer organizar o catálogo"
                  defaultValue={edit === "new" ? "" : edit.data.confirmedNeed}
                />
              </label>
              <label className="consent-label">
                <input
                  name="doNotContact"
                  type="checkbox"
                  defaultChecked={
                    edit !== "new" && Boolean(edit.data.doNotContact)
                  }
                />{" "}
                Não contatar esta empresa
              </label>
            </fieldset>
            <label>
              Histórico e observações
              <textarea
                name="description"
                maxLength={10000}
                defaultValue={edit === "new" ? "" : edit.data.description}
              />
            </label>
            <div className="form-actions">
              {edit !== "new" && (
                <button
                  type="button"
                  className="danger-button"
                  onClick={async () => {
                    if (
                      confirm(
                        "Excluir este lead? Esta ação não pode ser desfeita.",
                      )
                    ) {
                      await removeRecord(edit.id).catch(() => {});
                      close();
                    }
                  }}
                >
                  Excluir
                </button>
              )}
              <button type="button" className="secondary" onClick={close}>
                Cancelar
              </button>
              <button className="primary" disabled={busy}>
                {busy ? "Salvando…" : "Salvar lead"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
