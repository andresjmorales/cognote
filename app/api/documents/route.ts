import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  STUDIO_DOCUMENTS_BUCKET,
  STUDIO_DOCUMENT_MAX_COUNT,
  documentStoragePath,
  titleFromFilename,
  validateDocumentContent,
  validateDocumentUpload,
} from "@/lib/studio-documents";
import { sha256Hex } from "@/lib/sheet-music";

export async function POST(req: NextRequest) {
  try {
    return await handleUpload(req);
  } catch (err) {
    console.error("studio document POST:", err);
    return NextResponse.json(
      { error: "Upload failed unexpectedly. Please try again." },
      { status: 500 }
    );
  }
}

async function handleUpload(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { count } = await supabase
    .from("studio_documents")
    .select("id", { count: "exact", head: true })
    .eq("teacher_id", user.id);
  if ((count ?? 0) >= STUDIO_DOCUMENT_MAX_COUNT) {
    return NextResponse.json(
      {
        error: `You can keep up to ${STUDIO_DOCUMENT_MAX_COUNT} documents. Delete some you no longer need.`,
      },
      { status: 403 }
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    console.error("studio document formData:", err);
    return NextResponse.json(
      {
        error:
          "Could not read the upload. The file may be too large for this connection. Try again.",
      },
      { status: 400 }
    );
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "file required" }, { status: 400 });
  }
  const validation = validateDocumentUpload(file);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const title = (String(form.get("title") ?? "").trim() || titleFromFilename(file.name)).slice(0, 200);
  const description = String(form.get("description") ?? "").trim().slice(0, 1000);
  const shared_with_families = form.get("shared_with_families") === "true";

  const buffer = Buffer.from(await file.arrayBuffer());
  const content = validateDocumentContent(file.name, buffer);
  if (!content.ok) {
    return NextResponse.json({ error: content.error }, { status: 400 });
  }
  const hash = sha256Hex(buffer);

  const { data: existing } = await supabase
    .from("studio_documents")
    .select("id, title")
    .eq("teacher_id", user.id)
    .eq("sha256", hash)
    .maybeSingle();
  if (existing) {
    return NextResponse.json(
      { error: `This file is already in your documents as “${existing.title}”.` },
      { status: 409 }
    );
  }

  const id = crypto.randomUUID();
  const storage_path = documentStoragePath(user.id, id, file.name);
  const mime_type = validation.type.mime;

  const service = createServiceClient();
  const { error: uploadError } = await service.storage
    .from(STUDIO_DOCUMENTS_BUCKET)
    .upload(storage_path, buffer, {
      // The bucket's allow-list matches bare types, without charset params.
      contentType: mime_type.split(";")[0],
      upsert: false,
    });
  if (uploadError) {
    console.error("studio document upload:", uploadError);
    return NextResponse.json({ error: "Failed to store file" }, { status: 500 });
  }

  const { data: doc, error: insertError } = await supabase
    .from("studio_documents")
    .insert({
      id,
      teacher_id: user.id,
      title,
      description,
      original_filename: file.name,
      storage_path,
      mime_type,
      byte_size: buffer.byteLength,
      sha256: hash,
      shared_with_families,
    })
    .select("id, title")
    .single();

  if (insertError) {
    console.error("studio document insert:", insertError);
    await service.storage.from(STUDIO_DOCUMENTS_BUCKET).remove([storage_path]);
    return NextResponse.json({ error: "Failed to save document" }, { status: 500 });
  }

  return NextResponse.json({ document: doc }, { status: 201 });
}
