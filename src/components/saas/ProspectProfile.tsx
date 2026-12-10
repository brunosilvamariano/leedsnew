"use client";
import { useState } from "react";
import { useRecords, refreshRecords } from "@/lib/records-client";
import {
  defaultProspectProfile,
  type ProspectProfile as Profile,
} from "@/lib/prospect-qualification";

export function useProspectProfile() {
  const records = useRecords<Profile>("prospect-profile");
  const record = records.at(-1);
  return { profile: record?.data ?? defaultProspectProfile, record };
}

export function ProspectProfile() {
  const { profile, record } = useProspectProfile();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const list = (key: string) => [
      ...new Set(
        String(form.get(key) || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    const data: Profile = {
      sellerName: String(form.get("sellerName") || ""),
      companyName: String(form.get("companyName") || ""),
      offer: String(form.get("offer") || ""),
      benefit: String(form.get("benefit") || ""),
      service: form.get("service") === "general" ? "general" : "websites",
      targetNiches: list("targetNiches"),
      targetCities: list("targetCities"),
      excludedNiches: list("excludedNiches"),
      minReviews: Number(form.get("minReviews")),
    };
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/prospect-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Não foi possível salvar.");
      await refreshRecords();
      setMessage(
        "Perfil salvo. A prioridade das empresas e as sugestões de mensagem foram atualizadas.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Falha de conexão.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel profile-panel" aria-label="Perfil de prospecção">
      <h2>Sua oferta e seu cliente ideal</h2>
      <p>
        Comece amplo e ajuste com as conversas. Negócios marcados como Ganho
        ajudam a identificar perfis semelhantes.
      </p>
      <form
        className="form-stack"
        key={record?.updatedAt ?? "default"}
        onSubmit={save}
      >
        <div className="form-grid">
          <label>
            Seu nome nas mensagens
            <input
              name="sellerName"
              maxLength={100}
              defaultValue={profile.sellerName}
            />
          </label>
          <label>
            Sua empresa
            <input
              name="companyName"
              maxLength={160}
              defaultValue={profile.companyName}
            />
          </label>
        </div>
        <label>
          O que você oferece
          <textarea
            name="offer"
            required
            minLength={3}
            maxLength={500}
            defaultValue={profile.offer}
          />
        </label>
        <label>
          Benefício que você consegue entregar
          <textarea
            name="benefit"
            required
            minLength={3}
            maxLength={500}
            defaultValue={profile.benefit}
          />
        </label>
        <div className="form-grid">
          <label>
            Tipo de oferta
            <select name="service" defaultValue={profile.service}>
              <option value="websites">
                Sites, páginas, sistemas e catálogos
              </option>
              <option value="general">Outra oferta</option>
            </select>
          </label>
          <label>
            Mínimo desejado de avaliações no Google
            <input
              name="minReviews"
              type="number"
              min={0}
              max={100000}
              defaultValue={profile.minReviews}
            />
          </label>
          <label>
            Segmentos preferidos
            <input
              name="targetNiches"
              maxLength={2000}
              placeholder="Ex.: restaurantes, clínicas, lojas"
              defaultValue={profile.targetNiches.join(", ")}
            />
          </label>
          <label>
            Cidades preferidas
            <input
              name="targetCities"
              maxLength={2000}
              placeholder="Separe por vírgulas"
              defaultValue={profile.targetCities.join(", ")}
            />
          </label>
        </div>
        <label>
          Segmentos que você não quer atender
          <input
            name="excludedNiches"
            maxLength={2000}
            defaultValue={profile.excludedNiches.join(", ")}
          />
        </label>
        <small className="muted">
          Campos de segmento e cidade vazios aceitam qualquer perfil. A nota
          organiza prioridades; orçamento e interesse precisam ser confirmados
          na conversa.
        </small>
        <button className="primary" disabled={busy}>
          {busy ? "Salvando…" : "Salvar perfil de prospecção"}
        </button>
        {message && <p role="status">{message}</p>}
      </form>
    </section>
  );
}
