import type { Company } from "@/data/companies";
import type { PaymentPlan } from "./payment-plan";
export const stages = [
  "Novo",
  "Contatado",
  "Proposta",
  "Negociação",
  "Ganho",
  "Perdido",
] as const;
export type Stage = (typeof stages)[number];
export type LeadData = Company & {
  stage: Stage;
  value: number;
  contactAt?: string;
  description?: string;
  paymentPlan?: PaymentPlan;
  decisionMaker?: string;
  confirmedNeed?: string;
  budget?: string;
  timing?: string;
  lossReason?: string;
  doNotContact?: boolean;
  whatsappOptIn?: boolean;
  whatsappConsentNote?: string;
};
export type NoteData = {
  title: string;
  content: string;
  category: string;
  color: string;
  pinned: boolean;
  date?: string;
  repeatYearly?: boolean;
};
export type EventData = {
  title: string;
  date: string;
  leadId: string;
  detail: string;
  done: boolean;
  type: string;
  outreach?: {
    channel?: string;
    status?: "manual" | "pending" | "sent" | "failed" | "unknown";
    providerId?: string;
    requestId?: string;
  };
};
export type RecordItem<T = Record<string, unknown>> = {
  id: string;
  kind: string;
  data: T;
  createdAt: string;
  updatedAt: string;
};
export type PublicUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
};
