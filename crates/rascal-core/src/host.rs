//! Herramientas que Rascal ofrece a Claude: un servidor MCP servido por el propio anfitrión.
//!
//! Claude Code admite servidores MCP "del SDK": se declaran con
//! `--mcp-config '{"mcpServers":{"rascal":{"type":"sdk","name":"rascal"}}}'` y en `initialize`
//! (`sdkMcpServers: ["rascal"]`), y la CLI les habla por el canal de control: cada mensaje
//! JSON-RPC llega como `control_request` con `subtype: "mcp_message"` y se responde con
//! `{"mcp_response": <respuesta JSON-RPC>}`. Sin puertos ni procesos aparte, y compatible con
//! `--strict-mcp-config`: los MCP del usuario siguen fuera (comprobado con la CLI 2.1.353,
//! ver `docs/product/INVENTARIO-Y-CONTROL.md` §2).
//!
//! Este módulo no sabe qué hacen las herramientas: las pone el anfitrión ([`HostTools`]).

use std::fmt;
use std::sync::Arc;

use serde_json::{json, Value};

/// Nombre del servidor. Las herramientas se ven en Claude como `mcp__rascal__<nombre>`.
pub const SERVER: &str = "rascal";

/// Regla de permisos que autoriza todas las herramientas de Rascal sin preguntar.
pub const ALLOW_ALL: &str = "mcp__rascal";

#[derive(Debug, Clone)]
pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    /// JSON Schema de los argumentos.
    pub input_schema: Value,
    /// Solo lee: Claude Code la puede usar también en modo Plan.
    pub read_only: bool,
}

/// Lo que hacen las herramientas. `call` devuelve el texto para Claude, o el error que debe ver.
pub trait HostTools: Send + Sync {
    fn tools(&self) -> Vec<ToolDef>;
    fn call(&self, name: &str, args: &Value) -> Result<String, String>;
    /// Instrucciones breves para el prompt del sistema: qué es Rascal y dónde está Claude.
    fn instructions(&self) -> Option<String> {
        None
    }
}

/// Herramientas del anfitrión, para pasarlas al abrir una sesión.
#[derive(Clone)]
pub struct Tools(pub Arc<dyn HostTools>);

impl fmt::Debug for Tools {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.0.tools().iter().map(|t| t.name)).finish()
    }
}

/// Valor de `--mcp-config` que declara el servidor de Rascal.
pub fn mcp_config() -> String {
    json!({ "mcpServers": { SERVER: { "type": "sdk", "name": SERVER } } }).to_string()
}

/// Responde un mensaje JSON-RPC de la CLI. `None` para las notificaciones (sin `id`).
pub fn handle(tools: &dyn HostTools, msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or_default();
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").cloned().unwrap_or(json!("2025-06-18")),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": SERVER, "version": env!("CARGO_PKG_VERSION") },
        })),
        "tools/list" => Ok(json!({
            "tools": tools.tools().iter().map(|t| json!({
                "name": t.name,
                "description": t.description,
                "inputSchema": t.input_schema,
                "annotations": { "readOnlyHint": t.read_only },
            })).collect::<Vec<_>>(),
        })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            // Un fallo de la herramienta es un resultado con `isError`: Claude lo lee y corrige.
            Ok(match tools.call(name, &args) {
                Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            })
        }
        "ping" => Ok(json!({})),
        other => Err(json!({ "code": -32601, "message": format!("método no soportado: {other}") })),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Echo;

    impl HostTools for Echo {
        fn tools(&self) -> Vec<ToolDef> {
            vec![ToolDef { name: "echo", description: "Repite", input_schema: json!({ "type": "object" }), read_only: true }]
        }
        fn call(&self, name: &str, args: &Value) -> Result<String, String> {
            match name {
                "echo" => Ok(args.get("text").and_then(Value::as_str).unwrap_or_default().to_string()),
                other => Err(format!("no existe {other}")),
            }
        }
    }

    #[test]
    fn speaks_mcp_over_control_messages() {
        let init = handle(&Echo, &json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersion": "2025-11-25" } })).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        assert!(handle(&Echo, &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
        let list = handle(&Echo, &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], "echo");
        assert_eq!(list["result"]["tools"][0]["annotations"]["readOnlyHint"], true);
        let ok = handle(&Echo, &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "echo", "arguments": { "text": "hola" } } })).unwrap();
        assert_eq!(ok["result"]["content"][0]["text"], "hola");
        let bad = handle(&Echo, &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "otra" } })).unwrap();
        assert_eq!((bad["result"]["isError"].as_bool(), bad["result"]["content"][0]["text"].as_str()), (Some(true), Some("no existe otra")));
        let unknown = handle(&Echo, &json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" })).unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
        assert!(mcp_config().contains("\"type\":\"sdk\""));
    }
}
