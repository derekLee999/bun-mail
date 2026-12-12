import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select, Switch } from "glisse";
import type { Account, Mailbox, Rule, RuleCondition, RuleField } from "@shared/types";
import { RULE_FIELDS } from "@shared/rules.ts";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError } from "../lib/errors.ts";
import { mailboxDisplayName } from "../lib/format.ts";
import { buildFolderTree } from "../lib/folder-tree.ts";
import { useCurrentLocale } from "../lib/useLocale.ts";

interface AccountRulesProps {
  account: Account;
  /** The folders of the account; a rule files mail into one of them. */
  mailboxes: Mailbox[];
}

/** The rule that is being written; a rule without an id is a new one. */
interface RuleDraft {
  id: string | null;
  name: string;
  enabled: boolean;
  targetPath: string;
  keepInInbox: boolean;
  conditions: RuleCondition[];
}

function emptyDraft(targetPath: string): RuleDraft {
  return {
    id: null,
    name: "",
    enabled: true,
    targetPath,
    keepInInbox: true,
    conditions: [{ field: "from", value: "" }],
  };
}

/**
 * The filing rules of one account. A rule looks at the mail that arrives and
 * files it into a folder on the server: with "keep in inbox" the mail stays
 * in the inbox and a copy is filed, without it the mail is moved.
 */
export default function AccountRules({ account, mailboxes }: AccountRulesProps) {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  const [rules, setRules] = useState<Rule[]>([]);
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** The folders a rule can file mail into; the inbox is no target. */
  const targets = useMemo(
    () =>
      mailboxes.filter(
        (box) =>
          box.accountId === account.id && box.role !== "inbox" && box.role !== "all",
      ),
    [account.id, mailboxes],
  );
  /** The name of a folder with the folder it sits under, so two of them differ. */
  const targetLabel = (box: Mailbox) => {
    const delimiter = box.delimiter || "/";
    const index = box.path.lastIndexOf(delimiter);
    const name = mailboxDisplayName(box, locale);
    return index < 0 ? name : `${box.path.slice(0, index)} / ${name}`;
  };

  /** The folders as the tree the server holds, so the picker shows the shape. */
  const targetItems = useMemo(() => {
    const items: Array<{ value: string; label: string }> = [];
    const walk = (nodes: ReturnType<typeof buildFolderTree>, prefix: string) => {
      for (const node of nodes) {
        const label = prefix ? `${prefix} / ${targetLabel(node.box)}` : targetLabel(node.box);
        items.push({ value: node.box.path, label });
        walk(node.children, label);
      }
    };
    walk(buildFolderTree(targets), "");
    return items;
  }, [targets, locale]);

  /** The paths of the folders that are there; a rule whose target is gone says so. */
  const targetPaths = useMemo(
    () => new Set(targets.map((box) => box.path)),
    [targets],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api
      .rules(account.id)
      .then((result) => {
        if (!cancelled) setRules(result.rules);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setError(i18n.t("settings.manage.rules.loadFailed", { error: describeError(error) }));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account.id]);

  const fieldLabel = (field: RuleField) => t(`settings.manage.rules.fields.${field}`);

  const conditionValue = (condition: RuleCondition) => {
    if (condition.field === "hasAttachment") {
      return condition.value === "no"
        ? t("settings.manage.rules.values.noAttachment")
        : t("settings.manage.rules.values.hasAttachment");
    }
    return condition.value;
  };

  const saveRule = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = draft.id
        ? await api.updateRule(draft.id, {
            name: draft.name,
            enabled: draft.enabled,
            targetPath: draft.targetPath,
            keepInInbox: draft.keepInInbox,
            conditions: draft.conditions,
          })
        : await api.createRule({
            accountId: account.id,
            name: draft.name,
            enabled: draft.enabled,
            targetPath: draft.targetPath,
            keepInInbox: draft.keepInInbox,
            conditions: draft.conditions,
          });
      setRules((previous) => {
        const rest = previous.filter((rule) => rule.id !== saved.id);
        return [...rest, saved].sort((a, b) => a.sortOrder - b.sortOrder);
      });
      setDraft(null);
    } catch (caught) {
      setError(i18n.t("settings.manage.rules.saveFailed", { error: describeError(caught) }));
    } finally {
      setSaving(false);
    }
  };

  const removeRule = async (rule: Rule) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteRule(rule.id);
      setRules((previous) => previous.filter((item) => item.id !== rule.id));
    } catch (caught) {
      setError(i18n.t("settings.manage.rules.saveFailed", { error: describeError(caught) }));
    } finally {
      setSaving(false);
    }
  };

  const toggleRule = async (rule: Rule) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api.updateRule(rule.id, { enabled: !rule.enabled });
      setRules((previous) =>
        previous.map((item) => (item.id === saved.id ? saved : item)),
      );
    } catch (caught) {
      setError(i18n.t("settings.manage.rules.saveFailed", { error: describeError(caught) }));
    } finally {
      setSaving(false);
    }
  };

  /** Runs a rule over the mail that is already in the inbox. */
  const applyRule = async (rule: Rule) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.applyRule(rule.id);
      setNotice(i18n.t("settings.manage.rules.applied", { count: result.filed }));
    } catch (caught) {
      setError(i18n.t("settings.manage.rules.applyFailed", { error: describeError(caught) }));
    } finally {
      setSaving(false);
    }
  };

  const updateCondition = (index: number, patch: Partial<RuleCondition>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            conditions: current.conditions.map((condition, position) =>
              position === index ? { ...condition, ...patch } : condition,
            ),
          }
        : current,
    );
  };

  const addCondition = () => {
    setDraft((current) =>
      current
        ? { ...current, conditions: [...current.conditions, { field: "from", value: "" }] }
        : current,
    );
  };

  const removeCondition = (index: number) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            conditions: current.conditions.filter((_, position) => position !== index),
          }
        : current,
    );
  };

  return (
    <section aria-label={t("settings.manage.tabs.rules")}>
      <p className="settings-panel-hint">{t("settings.manage.rules.hint")}</p>

      {error ? <div className="form-error">{error}</div> : null}
      {notice ? <div className="manage-rule-notice">{notice}</div> : null}

      <div className="settings-group">
        <h3 className="settings-group-title">{t("settings.manage.rules.title")}</h3>
        <div className="manage-rule-list">
          {loading && rules.length === 0 ? (
            <div className="manage-rule-empty">{t("settings.manage.rules.loading")}</div>
          ) : null}
          {!loading && rules.length === 0 && !draft ? (
            <div className="manage-rule-empty">{t("settings.manage.rules.empty")}</div>
          ) : null}
          {rules.map((rule) => (
            <div className={`manage-rule-card${rule.enabled ? "" : " is-off"}`} key={rule.id}>
              <div className="manage-rule-head">
                <span className="manage-rule-name">
                  {rule.name || t("settings.manage.rules.untitled")}
                </span>
                <button
                  type="button"
                  className="settings-switch"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={t("settings.manage.rules.enabled")}
                  title={t("settings.manage.rules.enabled")}
                  onClick={() => void toggleRule(rule)}
                >
                  <span className="settings-switch-thumb" />
                </button>
              </div>
              <div className="manage-rule-conditions">
                {rule.conditions.map((condition, index) => (
                  <div className="manage-rule-condition" key={index}>
                    <span className="manage-rule-condition-field">
                      {fieldLabel(condition.field)}
                    </span>
                    <span className="manage-rule-condition-value">
                      {conditionValue(condition)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="manage-rule-target">
                <span className="manage-rule-target-label">{t("settings.manage.rules.target")}</span>
                {targetPaths.has(rule.targetPath) ? (
                  <span className="manage-rule-target-value">
                    {targetLabel(targets.find((box) => box.path === rule.targetPath)!)}
                  </span>
                ) : (
                  <span className="manage-rule-target-value is-missing">
                    {rule.targetPath} · {t("settings.manage.rules.targetMissing")}
                  </span>
                )}
                <span className="manage-rule-mode">
                  {rule.keepInInbox
                    ? t("settings.manage.rules.keepInInbox")
                    : t("settings.manage.rules.moveOnly")}
                </span>
              </div>
              <div className="manage-rule-actions">
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    setDraft({
                      id: rule.id,
                      name: rule.name,
                      enabled: rule.enabled,
                      targetPath: rule.targetPath,
                      keepInInbox: rule.keepInInbox,
                      conditions: rule.conditions.map((condition) => ({ ...condition })),
                    })
                  }
                >
                  {t("settings.manage.rules.edit")}
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={saving}
                  onClick={() => void applyRule(rule)}
                >
                  {t("settings.manage.rules.apply")}
                </button>
                <button
                  type="button"
                  className="btn small ghost is-danger"
                  disabled={saving}
                  onClick={() => void removeRule(rule)}
                >
                  {t("settings.manage.rules.delete")}
                </button>
              </div>
            </div>
          ))}

          {draft ? (
            <div className="manage-rule-card is-editing">
              <div className="settings-field">
                <span>{t("settings.manage.rules.name")}</span>
                <Input
                  value={draft.name}
                  onValueChange={(name) => setDraft({ ...draft, name })}
                  placeholder={t("settings.manage.rules.namePlaceholder")}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>

              <div className="manage-rule-editor-title">
                {t("settings.manage.rules.conditions")}
              </div>
              {draft.conditions.map((condition, index) => (
                <div className="manage-rule-editor-row" key={index}>
                  <span className="select">
                    <Select
                      items={RULE_FIELDS.map((field) => ({
                        value: field,
                        label: fieldLabel(field),
                      }))}
                      value={condition.field}
                      onValueChange={(field) =>
                        updateCondition(index, { field: field as RuleField, value: "" })
                      }
                    />
                  </span>
                  {condition.field === "hasAttachment" ? (
                    <span className="select">
                      <Select
                        items={[
                          { value: "yes", label: t("settings.manage.rules.values.hasAttachment") },
                          { value: "no", label: t("settings.manage.rules.values.noAttachment") },
                        ]}
                        value={condition.value || "yes"}
                        onValueChange={(value) => updateCondition(index, { value })}
                      />
                    </span>
                  ) : condition.field === "olderThanDays" ? (
                    <Input
                      type="number"
                      min={0}
                      value={condition.value}
                      onValueChange={(value) => updateCondition(index, { value })}
                      placeholder={t("settings.manage.rules.values.days")}
                    />
                  ) : (
                    <Input
                      value={condition.value}
                      onValueChange={(value) => updateCondition(index, { value })}
                      placeholder={t("settings.manage.rules.values.text")}
                    />
                  )}
                  <button
                    type="button"
                    className="manage-rule-remove"
                    title={t("settings.manage.rules.removeCondition")}
                    aria-label={t("settings.manage.rules.removeCondition")}
                    onClick={() => removeCondition(index)}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className="btn small ghost" onClick={addCondition}>
                {t("settings.manage.rules.addCondition")}
              </button>

              <label className="settings-field manage-rule-target-field">
                <span>{t("settings.manage.rules.target")}</span>
                <span className="select">
                  <Select
                    items={targetItems}
                    value={draft.targetPath}
                    onValueChange={(targetPath) => setDraft({ ...draft, targetPath })}
                  />
                </span>
              </label>

              <label className="manage-rule-keep">
                <input
                  type="checkbox"
                  checked={draft.keepInInbox}
                  onChange={(event) =>
                    setDraft({ ...draft, keepInInbox: event.target.checked })
                  }
                />
                <span>{t("settings.manage.rules.keepInInboxHint")}</span>
              </label>

              <div className="manage-rule-editor-actions">
                <Button size="sm" variant="filled" loading={saving} onClick={() => void saveRule()}>
                  {t("common.save")}
                </Button>
                <Button size="sm" disabled={saving} onClick={() => setDraft(null)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          {!draft ? (
            <div className="settings-new manage-rule-new">
              <Button
                size="sm"
                onClick={() => setDraft(emptyDraft(targets[0]?.path ?? ""))}
                disabled={targets.length === 0}
              >
                {t("settings.manage.rules.new")}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
