// Papers besides normal A4: their sizes, and the words for them.
export type PaperRow = {
  id: number; shop_id: number; name: string; size: string; bw_price: number; colour_price: number;
  two_sided: number; colour_printer: number; available: number;
};

/** The names that the print program knows. */
export const paperSizes = ["A4", "A3", "A5", "Letter", "Legal"];
/** With normal A4 this still fits in one WhatsApp list, which has 10 rows. */
export const maxPapers = 8;
export const normalName = "Normal A4";

/** Two orders with the same key can print after each other without a change of paper. */
export const paperKey = (paper: { name: string; size: string }) => `${paper.name.toLowerCase()}|${paper.size}`;

/** "Bond paper, A4", but only "A3" for a paper that is called A3. */
export const nameAndSize = (name: string, size: string) => (name.toLowerCase().split(" ").includes(size.toLowerCase()) ? name : `${name}, ${size}`);
export const paperWords = (order: { paper_name: string; paper_size: string }) => (order.paper_name ? nameAndSize(order.paper_name, order.paper_size) : "normal A4");
