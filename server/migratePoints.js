import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

async function migrate() {
    try {
        const mongoUri = process.env.MONGO_URI;
        if (!mongoUri) {
            throw new Error('MONGO_URI environment variable is required.');
        }
        await mongoose.connect(mongoUri);
        console.log('Connected to DB');
        
        const db = mongoose.connection.db;
        const playersCollection = db.collection('players');
        
        const playersToMigrate = await playersCollection.find({ points: { $type: 'number' } }).toArray();
        console.log(`Found ${playersToMigrate.length} players to migrate`);
        
        let updatedCount = 0;
        for (const p of playersToMigrate) {
            await playersCollection.updateOne(
                { _id: p._id },
                { $set: { points: { total: p.points, batting: 0, bowling: 0, fielding: 0, announcement: 0 } } }
            );
            updatedCount++;
        }
        
        console.log(`Migrated ${updatedCount} players successfully.`);
    } catch (e) {
        console.error('Migration failed:', e);
    } finally {
        await mongoose.disconnect();
        console.log('Disconnected from DB');
    }
}

migrate();
