This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

---

## Supabase Migrations

Toàn bộ migration SQL cho tìm kiếm AI (`pgvector`, `pg_trgm`, `unaccent`, `drive_file_embeddings`, `drive_file_chunks`, `match_drive_files`, `match_drive_files_lexical`) nằm trong [`supabase/migrations/`](./supabase/migrations). Xem hướng dẫn áp dụng và kiểm tra tại [`supabase/README.md`](./supabase/README.md).

## Đánh giá tìm kiếm AI trên dữ liệu thật (`eval-live`)

Bộ test trong `pnpm test` dùng embedding/reranker giả lập tất định để kiểm tra hồi quy nhanh trên CI. Để đo chất lượng tìm kiếm thật trên Google Drive + Supabase + Voyage/LLM của bạn:

1. **Gán nhãn 30–50 truy vấn thật**:
   - Sao chép file mẫu:
     ```bash
     cp scripts/eval-live.queries.example.json scripts/eval-live.queries.json
     ```
   - File `scripts/eval-live.queries.json` đã được đưa vào `.gitignore` (không commit dữ liệu thật).
   - Chọn 30–50 truy vấn trải đều các nhóm khó:
     - `synonym`: từ đồng nghĩa (*"xe hơi"* vs *"ô tô"*).
     - `caption-only`: ảnh/video có tên vô nghĩa (`IMG_4021.jpg`) chỉ tìm được qua mô tả ảnh.
     - `unaccented`: truy vấn tiếng Việt không dấu.
     - `constraint` / `date-range`: ràng buộc loại tệp, số lượng, sắp xếp, khoảng ngày.
     - `ambiguous`: truy vấn hội thoại mơ hồ.
   - Điền `relevantFileIds` bằng Google Drive file ID tương ứng của các tệp đúng.

2. **Chạy đánh giá**:
   ```bash
   pnpm dlx tsx --tsconfig tsconfig.json --env-file=.env.local scripts/eval-live.ts
   ```
   So sánh đường SQL thật (`pgvector` + `pg_trgm` + `RRF` + `Rerank`) với đường dự phòng bộ nhớ RAM:
   ```bash
   pnpm dlx tsx --tsconfig tsconfig.json --env-file=.env.local scripts/eval-live.ts --compare
   ```

3. **Cách đọc kết quả**:
   - **Recall@10**: tỷ lệ truy vấn tìm thấy ít nhất 1 tệp đúng trong top 10 (mục tiêu ≥ 85–90% trên kho thật).
   - **MRR (Mean Reciprocal Rank)**: độ ưu tiên xếp hạng đầu (1.0000 = luôn đứng #1, 0.5000 = trung bình đứng #2).
   - **p50 / p95 (ms)**: độ trễ trung vị và phân vị 95% của toàn bộ luồng tìm kiếm.
   - **degraded**: số truy vấn bị lỗi Supabase RPC và phải hạ cấp sang đường dự phòng.
