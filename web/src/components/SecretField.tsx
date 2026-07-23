import { KeyRound } from "lucide-react";
import type {
  AdminSecretDescriptor,
  SecretOperation,
} from "../types";

interface SecretFieldProps {
  id: string;
  label: string;
  descriptor: AdminSecretDescriptor;
  operation: SecretOperation;
  error?: string;
  onChange: (operation: SecretOperation) => void;
}

const sourceLabels = {
  environment: "环境变量",
  web: "Web 设置",
  unset: "未设置",
} as const;

export function SecretField({
  id,
  label,
  descriptor,
  operation,
  error,
  onChange,
}: SecretFieldProps) {
  return (
    <div className={`secret-editor ${error ? "has-error" : ""}`}>
      <div className="secret-editor-heading">
        <label htmlFor={`${id}-mode`}>{label}</label>
        <span className={`secret-state ${descriptor.configured ? "is-configured" : ""}`}>
          <KeyRound size={13} strokeWidth={1.8} aria-hidden="true" />
          {descriptor.configured ? "已配置" : "未配置"} · {sourceLabels[descriptor.source]}
        </span>
      </div>
      <div className="secret-editor-controls">
        <select
          id={`${id}-mode`}
          aria-label={`${label}操作`}
          aria-invalid={Boolean(error)}
          value={operation.mode}
          onChange={(event) => {
            const mode = event.target.value as SecretOperation["mode"];
            onChange(mode === "replace" ? { mode, value: "" } : { mode });
          }}
        >
          <option value="keep">保持不变</option>
          <option value="replace">替换密钥</option>
          <option value="inherit" disabled={descriptor.environmentConfigured !== true}>
            继承环境变量{descriptor.environmentConfigured === true ? "" : "（未设置）"}
          </option>
          <option value="clear">清除密钥</option>
        </select>
        {operation.mode === "replace" ? (
          <input
            id={`${id}-value`}
            type="password"
            autoComplete="new-password"
            aria-label={`新的${label}`}
            aria-invalid={Boolean(error)}
            placeholder="仅写入，不会再次显示"
            value={operation.value}
            onChange={(event) => onChange({ mode: "replace", value: event.target.value })}
          />
        ) : (
          <p>
            {operation.mode === "clear"
              ? "保存后将移除当前密钥。"
              : operation.mode === "inherit"
                ? "保存后移除 Web 覆盖并读取环境变量。"
                : "密钥原值不会发送到浏览器。"}
          </p>
        )}
      </div>
      {error ? <small className="field-error">{error}</small> : null}
    </div>
  );
}
