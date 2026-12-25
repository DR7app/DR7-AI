import { getCorsOrigin } from './cors-headers'
import type { Handler } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { requireAuth } from './require-auth'

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Copia completa delle schede da eliminare: scheda, vecchia tabella customers,
// messaggi di compleanno e id delle cauzioni collegate.
async function salvaNelCestino(
  db: ReturnType<typeof createClient>,
  ids: string[],
  eliminatoDa: string | null,
): Promise<{ errore: string | null; compleanni: number }> {
  if (ids.length === 0) return { errore: null, compleanni: 0 };
  const { data: schede, error: e1 } = await db.from("customers_extended").select("*").in("id", ids);
  if (e1) return { errore: e1.message, compleanni: 0 };
  const { data: vecchie } = await db.from("customers").select("*").in("id", ids);
  const { data: compleanni } = await db.from("birthday_messages").select("*").in("customer_id", ids);
  const { data: cauzioni } = await db.from("cauzioni").select("id, cliente_id").in("cliente_id", ids);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const righe = (schede || []).map((c: any) => ({
    tipo: "cliente",
    entity_id: c.id,
    etichetta: [c.nome, c.cognome].filter(Boolean).join(" ") || c.ragione_sociale || c.denominazione || c.email || null,
    eliminato_da: eliminatoDa,
    dati: {
      cliente: c,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      customers: (vecchie || []).filter((v: any) => v.id === c.id),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      birthday_messages: (compleanni || []).filter((m: any) => m.customer_id === c.id),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      cauzioni_ids: (cauzioni || []).filter((z: any) => z.cliente_id === c.id).map((z: any) => z.id),
    },
  }));
  if (righe.length === 0) return { errore: null, compleanni: 0 };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: e2 } = await (db.from("elementi_eliminati") as any).insert(righe);
  if (e2) return { errore: e2.message, compleanni: 0 };
  return { errore: null, compleanni: (compleanni || []).length };
}

const handler: Handler = async (event) => {
  // CORS headers
  const headers = {
    "Access-Control-Allow-Origin": getCorsOrigin(event.headers.origin),
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  }

  // Require authentication
  const { user: authUser, error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error("Missing Supabase credentials");
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Server configuration error" }),
    };
  }

  // Create admin client with service role
  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const { action, customerId, customerIds, status, keeperId, duplicateIds, updates, sourceId } = JSON.parse(event.body || "{}");

    if (!action) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing action parameter" }),
      };
    }

    // DELETE single customer
    if (action === "delete" && customerId) {
      console.log("[manage-customer] Deleting customer:", customerId);

      // Check if it's a temp ID (not a real customer in DB)
      if (customerId.startsWith("temp-")) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            success: true,
            message: "Temporary customer removed from view (not in database)",
          }),
        };
      }

      // 25/12/2026 (direzione): prima di eliminare si salva una copia completa
      // nel cestino (elementi_eliminati), da cui "Ripristina" nello storico la
      // rimette. Senza copia non si elimina. Prenotazioni, fatture, contratti e
      // cauzioni NON si toccano piu': le cauzioni perdono solo il cliente
      // (ON DELETE SET NULL) e il ripristino lo rimette.
      const copia = await salvaNelCestino(supabaseAdmin, [customerId], authUser?.email || null);
      if (copia.errore) {
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: "Eliminazione bloccata: non riesco a salvare la copia per il ripristino (" + copia.errore + ")" }),
        };
      }
      const birthdayCount = copia.compleanni;

      // Delete from customers_extended
      console.log("[manage-customer] Deleting from customers_extended:", customerId);
      const { error: extError, count: extCount } = await supabaseAdmin
        .from("customers_extended")
        .delete()
        .eq("id", customerId)
        .select();

      if (extError) {
        console.error("Error deleting from customers_extended:", extError);
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: "Failed to delete customer: " + extError.message }),
        };
      }
      console.log("[manage-customer] Deleted from customers_extended, count:", extCount);

      // Also delete from customers table for backward compatibility
      const { error: custError } = await supabaseAdmin
        .from("customers")
        .delete()
        .eq("id", customerId);

      if (custError) {
        console.warn("Error deleting from customers (may not exist):", custError);
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          message: "Customer deleted",
          deletedBirthdays: birthdayCount || 0
        }),
      };
    }

    // UPDATE STATUS for single customer
    if (action === "updateStatus" && customerId) {
      console.log("[manage-customer] Updating status for:", customerId, "to:", status);

      if (customerId.startsWith("temp-")) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({
            error: "Cannot update status for temporary customer. Save the customer first.",
          }),
        };
      }

      const { error } = await supabaseAdmin
        .from("customers_extended")
        .update({ status: status, updated_at: new Date().toISOString() })
        .eq("id", customerId);

      if (error) {
        console.error("Error updating customer status:", error);
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: error.message }),
        };
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ success: true, message: "Status updated" }),
      };
    }

    // BULK UPDATE STATUS
    if (action === "bulkUpdateStatus" && customerIds && Array.isArray(customerIds)) {
      console.log("[manage-customer] Bulk updating status for", customerIds.length, "customers to:", status);

      // Filter out temp IDs
      const realIds = customerIds.filter((id: string) => !id.startsWith("temp-"));
      const tempCount = customerIds.length - realIds.length;

      if (realIds.length === 0) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({
            error: "All selected customers are temporary. Save them first.",
          }),
        };
      }

      const { error } = await supabaseAdmin
        .from("customers_extended")
        .update({ status: status, updated_at: new Date().toISOString() })
        .in("id", realIds);

      if (error) {
        console.error("Error bulk updating statuses:", error);
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: error.message }),
        };
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          message: `Status updated for ${realIds.length} customers`,
          skippedTemp: tempCount,
        }),
      };
    }

    // BULK DELETE
    if (action === "bulkDelete" && customerIds && Array.isArray(customerIds)) {
      console.log("[manage-customer] Bulk deleting", customerIds.length, "customers");

      const realIds = customerIds.filter((id: string) => !id.startsWith("temp-"));

      if (realIds.length > 0) {
        const copia = await salvaNelCestino(supabaseAdmin, realIds, authUser?.email || null);
        if (copia.errore) {
          return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: "Eliminazione bloccata: non riesco a salvare la copia per il ripristino (" + copia.errore + ")" }),
          };
        }
        await supabaseAdmin.from("customers_extended").delete().in("id", realIds);
        await supabaseAdmin.from("customers").delete().in("id", realIds);
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          message: `Deleted ${realIds.length} customers`,
          skippedTemp: customerIds.length - realIds.length,
        }),
      };
    }

    // MERGE DUPLICATE — reassign all related data to keeper, then delete duplicates
    if (action === "mergeDuplicate" && keeperId && duplicateIds && Array.isArray(duplicateIds)) {
      console.log("[manage-customer] Merging duplicates into keeper:", keeperId, "duplicates:", duplicateIds);

      const realDupIds = duplicateIds.filter((id: string) => !id.startsWith("temp-"));
      if (realDupIds.length === 0) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ success: true, message: "No real duplicates to merge" }),
        };
      }

      // Update keeper fields if provided
      if (updates && Object.keys(updates).length > 0) {
        const { error: updateError } = await supabaseAdmin
          .from("customers_extended")
          .update({ ...updates, updated_at: new Date().toISOString() })
          .eq("id", keeperId);
        if (updateError) {
          console.error("[manage-customer] Error updating keeper:", updateError);
          return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: "Failed to update keeper: " + updateError.message }),
          };
        }
      }

      // Reassign bookings from duplicates to keeper
      const { error: bookingsErr } = await supabaseAdmin
        .from("bookings")
        .update({ customer_id: keeperId })
        .in("customer_id", realDupIds);
      if (bookingsErr) console.warn("[manage-customer] Bookings reassign warning:", bookingsErr.message);

      // Reassign cauzioni (by cliente_id) from duplicates to keeper
      const { error: cauzioniErr } = await supabaseAdmin
        .from("cauzioni")
        .update({ cliente_id: keeperId })
        .in("cliente_id", realDupIds);
      if (cauzioniErr) console.warn("[manage-customer] Cauzioni reassign warning:", cauzioniErr.message);

      // Reassign birthday_messages
      const { error: bdayErr } = await supabaseAdmin
        .from("birthday_messages")
        .update({ customer_id: keeperId })
        .in("customer_id", realDupIds);
      if (bdayErr) console.warn("[manage-customer] Birthday messages reassign warning:", bdayErr.message);

      // Reassign customer_memberships
      const { error: memberErr } = await supabaseAdmin
        .from("customer_memberships")
        .update({ client_id: keeperId })
        .in("client_id", realDupIds);
      if (memberErr) console.warn("[manage-customer] Memberships reassign warning:", memberErr.message);

      // Now safe to delete the duplicate customer records (no data loss)
      await supabaseAdmin.from("customers_extended").delete().in("id", realDupIds);
      await supabaseAdmin.from("customers").delete().in("id", realDupIds);

      console.log("[manage-customer] Merge complete. Reassigned all data from", realDupIds.length, "duplicates to keeper:", keeperId);

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          success: true,
          message: `Merged ${realDupIds.length} duplicates into keeper`,
          keeperId,
          mergedCount: realDupIds.length,
        }),
      };
    }

    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid action or missing parameters" }),
    };
  } catch (error: any) {
    console.error("[manage-customer] Error:", error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: error.message || "Internal server error" }),
    };
  }
};

export { handler };
