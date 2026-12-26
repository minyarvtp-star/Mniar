declare module "pg" {
  export class Pool {
    constructor(config?: any);
    query(query: string, values?: any[]): Promise<{ rows: any[]; rowCount: number | null }>;
    end(): Promise<void>;
  }
}
