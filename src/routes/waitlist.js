import { Hono } from 'hono';

const waitlist = new Hono();

// POST /api/waitlist - Join waitlist
waitlist.post('/', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { name, email, phone, categories, category, reason } = body;
  const finalCategories = categories || (category ? [category] : []);

  if (!name || !email || !phone || !reason) {
    return c.json({ success: false, message: 'Name, email, phone, and reason are required' }, 400);
  }

  if (!finalCategories || !Array.isArray(finalCategories) || finalCategories.length === 0) {
    return c.json({ success: false, message: 'At least one category must be selected' }, 400);
  }

  const client = c.env.DB;
  
  try {
    const checkResult = await client.query('SELECT * FROM waitlisters WHERE email = $1', [email]);
    if (checkResult.rows.length > 0) {
      return c.json({ success: false, message: 'This email is already on the waitlist' }, 409);
    }

    const insertQuery = `
      INSERT INTO waitlisters (name, email, phone, category, reason, created_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      RETURNING *
    `;
    
    const result = await client.query(insertQuery, [
      name, email, phone, JSON.stringify(finalCategories), reason
    ]);
    
    const row = result.rows[0];
    return c.json({ 
      success: true, 
      message: 'Successfully joined the waitlist!',
      data: {
        id: row.id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        categories: finalCategories,
        reason: row.reason,
        created_at: row.created_at
      }
    }, 201);
  } catch (error) {
    console.error('❌ Database error:', error.message);
    return c.json({ success: false, message: 'Server error. Please try again.', error: error.message }, 500);
  }
});

// GET /api/waitlist - Retrieve all waitlisters
waitlist.get('/', async (c) => {
  const client = c.env.DB;
  try {
    const result = await client.query('SELECT * FROM waitlisters ORDER BY created_at DESC');
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.category ? JSON.parse(row.category) : []
    }));
    return c.json({ success: true, count: waitlisters.length, data: waitlisters });
  } catch (error) {
    return c.json({ success: false, message: 'Server error' }, 500);
  }
});

// GET /api/waitlist/count - Get waitlist count
waitlist.get('/count', async (c) => {
  const client = c.env.DB;
  try {
    const result = await client.query('SELECT COUNT(*) FROM waitlisters');
    return c.json({ success: true, count: parseInt(result.rows[0].count) });
  } catch (error) {
    return c.json({ success: false, message: 'Server error' }, 500);
  }
});

// DELETE /api/waitlist/:email - Remove from waitlist
waitlist.delete('/:email', async (c) => {
  const email = c.req.param('email');
  const client = c.env.DB;

  try {
    const result = await client.query(
      'DELETE FROM waitlisters WHERE email = $1 RETURNING *',
      [email]
    );

    if (result.rows.length === 0) {
      return c.json({ success: false, message: 'Email not found' }, 404);
    }

    return c.json({ success: true, message: 'Removed from waitlist', data: result.rows[0] });
  } catch (error) {
    return c.json({ success: false, message: 'Server error' }, 500);
  }
});

export default waitlist;
