"use client";

import { useState } from "react";
import { Alert, Button, Field, Modal } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

export default function SettingsPage() {
  const { user, setUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deleteAccount() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount(password);
      setUser(null);
      window.location.replace("/");
    } catch (err) {
      setError(err instanceof ApiError ? (err.fields?.password ?? err.message) : "Could not delete your account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto h-full max-w-2xl overflow-y-auto px-4 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-5 text-sm">
        <p className="text-slate-500">Signed in as</p>
        <p className="font-medium">{user?.email}</p>
      </section>

      <section className="mt-6 rounded-xl border border-red-200 bg-white p-5">
        <h2 className="font-semibold text-red-700">Delete account</h2>
        <p className="mt-1 text-sm text-slate-600">
          Permanently deletes your account, every document and file, their search indexes, and all conversations. This can't be undone.
        </p>
        <Button variant="danger" className="mt-4" onClick={() => setOpen(true)}>
          Delete my account
        </Button>
      </section>

      <Modal
        open={open}
        title="Delete your account?"
        onClose={() => !busy && setOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={deleteAccount} loading={busy} disabled={!password}>
              Delete everything
            </Button>
          </>
        }
      >
        <p className="mb-4">Enter your password to confirm. All your documents and conversations will be erased.</p>
        <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Alert className="mt-3">{error}</Alert>}
      </Modal>
    </main>
  );
}
