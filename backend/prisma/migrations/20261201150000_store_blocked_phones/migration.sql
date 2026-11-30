-- CreateTable
CREATE TABLE "store_blocked_phones" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER NOT NULL,
    "phone" TEXT NOT NULL,
    "reason" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_blocked_phones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_blocked_phones_consumer_id_phone_key" ON "store_blocked_phones"("consumer_id", "phone");

-- AddForeignKey
ALTER TABLE "store_blocked_phones" ADD CONSTRAINT "store_blocked_phones_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "consumers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_blocked_phones" ADD CONSTRAINT "store_blocked_phones_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
