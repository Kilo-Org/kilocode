import { createSignal } from "solid-js"
import type { ExtensionMessage, QuestionRequest, SessionCostAlertMessage, WebviewMessage } from "../types/messages"

export function createCostAlertHandler(
  postMessage: (msg: WebviewMessage) => void,
  t: (key: string, params?: Record<string, string | number | boolean>) => string,
  visible: (alert: SessionCostAlertMessage) => boolean,
) {
  const [alerts, setAlerts] = createSignal<SessionCostAlertMessage[]>([])

  function handleMessage(message: ExtensionMessage) {
    if (message.type === "sessionCostAlert") {
      setAlerts((all) => [...all.filter((alert) => alert.sessionID !== message.sessionID), message])
    }
    if (message.type === "sessionCostAlertResolved") {
      setAlerts((all) => all.filter((alert) => alert.alertID !== message.alertID))
    }
  }

  function questions(): QuestionRequest[] {
    return alerts().map((alert) => ({
      id: alert.alertID,
      sessionID: alert.sessionID,
      autoSubmit: true,
      dismissResponse: "continue",
      rejectLabel: t("session.costAlert.stop"),
      tone: "warning",
      questions: [
        {
          header: t("session.costAlert.header"),
          question: visible(alert)
            ? t("session.costAlert.question", { limit: `$${alert.limit.toFixed(2)}`, cost: alert.cost })
            : t("session.costAlert.question.hidden"),
          custom: false,
          options: [{ label: t("session.costAlert.continue"), description: "" }],
        },
      ],
    }))
  }

  function reply(alertID: string, response: "continue" | "stop"): boolean {
    const alert = alerts().find((item) => item.alertID === alertID)
    if (!alert) return false
    postMessage({ type: "sessionCostAlertResponse", sessionID: alert.sessionID, alertID, response })
    return true
  }

  function close(id: string, dismiss: (id: string) => void) {
    if (alerts().some((alert) => alert.alertID === id)) return setAlerts((all) => all.filter((a) => a.alertID !== id))
    dismiss(id)
  }

  return { handleMessage, questions, reply, close }
}
