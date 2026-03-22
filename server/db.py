#เชื่อม DB
import psycopg2
import psycopg2.pool
from config import DB_CONFIG

try:
    db_pool = psycopg2.pool.ThreadedConnectionPool(2, 10, **DB_CONFIG)
    print("✅ เชื่อมต่อ PostgreSQL สำเร็จ!")
except Exception as e:
    print(f"❌ เชื่อมต่อ PostgreSQL ไม่ได้: {e}")
    db_pool = None

def get_conn():
    if db_pool:
        return db_pool.getconn()
    return None

def put_conn(conn):
    if db_pool and conn:
        db_pool.putconn(conn)