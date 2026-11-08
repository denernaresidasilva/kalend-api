CREATE TABLE "BookingWidgetSettings" (
 "companyId" UUID PRIMARY KEY REFERENCES "Company"(id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT FALSE,
 label TEXT NOT NULL DEFAULT 'Agendar horário',
 color TEXT NOT NULL DEFAULT '#2563eb',
 position TEXT NOT NULL DEFAULT 'RIGHT',
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "widget_label_length" CHECK (char_length(label) BETWEEN 1 AND 60),
 CONSTRAINT "widget_color" CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
 CONSTRAINT "widget_position" CHECK (position IN ('LEFT','RIGHT'))
);
