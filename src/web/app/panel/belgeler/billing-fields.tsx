"use client";

import { useId } from "react";
import type { BillingParty } from "./document-api";
import local from "./documents.module.css";

export const newParty = (): BillingParty => ({ kind: "individual", country: "TR" });

export function BillingFields({ value, change }: { value: BillingParty; change: (value: BillingParty) => void }) {
  const kindId = useId();
  const field = (key: Exclude<keyof BillingParty, "kind">, label: string, maxLength = 160, digits = false) =>
    <label className={local.field}>{label}
      <input value={value[key] ?? ""} maxLength={maxLength} inputMode={digits ? "numeric" : undefined}
        onChange={(event) => change({ ...value, [key]: event.target.value })} />
    </label>;

  return <div className={local.fields}>
    <div className={local.field}><label htmlFor={kindId}>Taraf türü</label>
      <select id={kindId} value={value.kind} onChange={(event) => change({ ...value, kind: event.target.value as BillingParty["kind"], taxId: "" })}>
        <option value="individual">Bireysel</option><option value="company">Kurumsal</option>
      </select>
    </div>
    {value.kind === "individual" ? <>
      {field("givenName", "Ad")}{field("familyName", "Soyad")}{field("taxId", "TCKN", 11, true)}
    </> : <>
      {field("name", "Ticari unvan")}{field("taxId", "VKN", 10, true)}{field("taxOffice", "Vergi dairesi")}
    </>}
    {field("street", "Cadde, sokak ve kapı numarası")}
    {field("district", "İlçe")}{field("city", "İl")}{field("country", "Ülke kodu", 2)}
    {field("mailbox", "e-Fatura etiketi (urn:mail:…)")}
  </div>;
}

export function PartyDetails({ value, title }: { value: BillingParty; title: string }) {
  return <section className={local.party}>
    <h4>{title}</h4>
    <p>{value.kind === "company" ? value.name : [value.givenName, value.familyName].join(" ")}</p>
    <p>{value.kind === "company" ? "VKN" : "TCKN"} {value.taxId}{value.taxOffice && ` · ${value.taxOffice}`}</p>
    <p>{[value.street, value.district, value.city, value.country].filter(Boolean).join(", ")}</p>
    {value.mailbox && <p>{value.mailbox}</p>}
  </section>;
}
