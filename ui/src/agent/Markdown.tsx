import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/** Los enlaces no navegan: dentro de la ventana de Tauri sacarían a la app de su página.
 *  Se muestran como texto con la dirección al pasar el ratón y se pueden copiar. */
const components: Components = {
  a: ({ children, href }) => (
    <span className="md-link" title={href}>
      {children}
    </span>
  ),
  img: ({ alt, src }) => <span className="md-link" title={typeof src === "string" ? src : undefined}>[imagen: {alt || "sin descripción"}]</span>,
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};

/** Respuesta del agente en Markdown (GFM). Sin HTML crudo: react-markdown lo escapa. */
export function AgentMarkdown({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </Markdown>
  );
}
