import { WhatsAppConnection } from "@/components/saas/WhatsAppConnection";
export default function Page() {
  return (
    <>
      <header className="page-heading">
        <div>
          <h1>Conecte seu WhatsApp</h1>
          <p>
            Leia o QR code para enviar mensagens pelo Bizpeek. As respostas
            continuam no seu WhatsApp.
          </p>
        </div>
      </header>
      <WhatsAppConnection />
    </>
  );
}
