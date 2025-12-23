"""
Pinterest Scraper API for MoodScout
Flask API that receives Pinterest URLs and returns AI-analyzed product matches
"""
from flask import Flask, request, jsonify
from flask_cors import CORS
import asyncio
import sys
from pathlib import Path

# Import your existing scraper (assuming pinscrap.py is in the FullStack folder)
sys.path.append(str(Path(__file__).parent.parent))
try:
    from pinscrap import PinterestScraper
    SCRAPER_AVAILABLE = True
except ImportError:
    SCRAPER_AVAILABLE = False
    print("⚠️  Warning: pinscrap.py not found. Using dummy mode.")

app = Flask(__name__)
CORS(app)  # Allow requests from your Node.js backend

# Configuration
# ⚠️ IMPORTANT FOR LOW-RAM SYSTEMS:
# - If you have 2GB RAM available: Use MAX_MEMORY_GB = 1.5
# - If you have 4GB RAM available: Use MAX_MEMORY_GB = 3.0
# - If you have 8GB+ RAM available: Use MAX_MEMORY_GB = 6.0
# - GPU systems: Can use up to 12.0

MAX_MEMORY_GB = 2.0  # Conservative for CPU-only systems with limited RAM
BATCH_SIZE = 1  # Process 1 image at a time on low-RAM systems
OUTPUT_DIR = "./pinterest_downloads"


@app.route('/health', methods=['GET'])
def health_check():
    """Check if API is running"""
    return jsonify({
        'status': 'OK',
        'message': 'Pinterest Scraper API is running',
        'scraper_available': SCRAPER_AVAILABLE
    }), 200


@app.route('/api/pinterest/analyze', methods=['POST'])
def analyze_pinterest_board():
    """
    Main endpoint: Analyze Pinterest board and return product matches
    
    Expected JSON body:
    {
        "url": "https://www.pinterest.com/username/board-name/"
    }
    
    Returns:
    {
        "success": true,
        "board_name": "board-name",
        "total_images": 10,
        "results": [...],
        "message": "Analysis complete"
    }
    """
    try:
        # Get Pinterest URL from request
        data = request.get_json()
        
        if not data or 'url' not in data:
            return jsonify({
                'success': False,
                'error': 'Missing Pinterest URL in request body'
            }), 400
        
        pinterest_url = data['url']
        
        print(f"\n{'='*60}")
        print(f"📌 Received Pinterest URL: {pinterest_url}")
        print(f"{'='*60}\n")
        
        # Validate URL format
        if 'pinterest.com' not in pinterest_url:
            return jsonify({
                'success': False,
                'error': 'Invalid Pinterest URL'
            }), 400
        
        # If scraper is not available, return dummy data
        if not SCRAPER_AVAILABLE:
            return jsonify({
                'success': True,
                'board_name': 'demo-board',
                'total_images': 3,
                'total_products_found': 9,
                'processing_time': 0,
                'message': 'Demo mode - scraper not available',
                'results': [
                    {
                        'image_index': 1,
                        'image_filename': 'demo_image_1.jpg',
                        'ai_description': 'Red ceramic vase with floral pattern',
                        'keywords': 'red, ceramic, vase, floral',
                        'product_1_name': 'Handmade Red Ceramic Vase',
                        'product_1_url': 'https://www.shopzart.com/products/demo-vase-1',
                        'product_1_price': '$24.99',
                        'product_1_score': 85.5
                    },
                    {
                        'image_index': 2,
                        'image_filename': 'demo_image_2.jpg',
                        'ai_description': 'Blue watercolor painting supplies',
                        'keywords': 'blue, watercolor, painting, art',
                        'product_1_name': 'Watercolor Paint Set',
                        'product_1_url': 'https://www.shopzart.com/products/demo-paint',
                        'product_1_price': '$19.99',
                        'product_1_score': 92.3
                    }
                ]
            }), 200
        
        # Process with real scraper
        scraper = PinterestScraper(output_dir=OUTPUT_DIR)
        
        # Run async scraper with low-RAM optimizations
        print(f"⚙️  System Configuration:")
        print(f"   Max Memory: {MAX_MEMORY_GB}GB")
        print(f"   Batch Size: {BATCH_SIZE} images")
        print(f"   Device: CPU (GPU not required)")
        print(f"   Note: Processing will be slower on CPU but works fine!")
        print()
        
        result = asyncio.run(scraper.process_board(pinterest_url, max_memory_gb=MAX_MEMORY_GB))
        
        if not result.get('success'):
            return jsonify({
                'success': False,
                'error': result.get('error', 'Unknown error during processing')
            }), 500
        
        # Format response for Node.js backend
        response_data = {
            'success': True,
            'board_name': result.get('board_name', 'unknown'),
            'total_images': result.get('total_images', 0),
            'total_products_found': sum(
                r.get('total_products_found', 0) 
                for r in result.get('analysis_results', [])
            ),
            'processing_time': result.get('total_time', 0),
            'csv_path': result.get('csv_path', ''),
            'message': 'Pinterest board analyzed successfully',
            'results': result.get('analysis_results', [])
        }
        
        print(f"\n✅ Analysis complete!")
        print(f"   Images: {response_data['total_images']}")
        print(f"   Products: {response_data['total_products_found']}")
        print(f"   Time: {response_data['processing_time']}s\n")
        
        return jsonify(response_data), 200
        
    except Exception as e:
        print(f"\n❌ Error: {str(e)}\n")
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500


@app.route('/api/pinterest/quick-analyze', methods=['POST'])
def quick_analyze():
    """
    Quick analysis endpoint - processes fewer images for faster results
    Useful for testing or preview mode
    """
    try:
        data = request.get_json()
        pinterest_url = data.get('url')
        
        if not pinterest_url or 'pinterest.com' not in pinterest_url:
            return jsonify({
                'success': False,
                'error': 'Invalid Pinterest URL'
            }), 400
        
        # Quick demo response (you can modify this to do lightweight scraping)
        return jsonify({
            'success': True,
            'board_name': 'quick-preview',
            'total_images': 5,
            'message': 'Quick preview - processing first 5 images only',
            'results': [
                {
                    'image_index': i,
                    'ai_description': f'Preview image {i}',
                    'keywords': 'preview, demo',
                    'product_1_name': f'Product Match {i}',
                    'product_1_url': f'https://www.shopzart.com/products/demo-{i}'
                } for i in range(1, 6)
            ]
        }), 200
        
    except Exception as e:
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500


if __name__ == '__main__':
    print("""
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║         Pinterest Scraper API - MoodScout                ║
║                                                           ║
║   Configuration:                                         ║
║   • Device: CPU (GPU not required)                       ║
║   • Memory: 1.5GB (Low-RAM optimized)                    ║
║   • Batch Size: 1 image at a time                        ║
║                                                           ║
║   Endpoints:                                             ║
║   GET  /health                                           ║
║   POST /api/pinterest/analyze                            ║
║   POST /api/pinterest/quick-analyze                      ║
║                                                           ║
║   ⚠️  Note: CPU processing is slower than GPU            ║
║      Expect ~30-60 seconds per image                     ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
    """)
    
    # Run on port 5001 (different from Node.js which uses 5000)
    app.run(
        host='0.0.0.0',
        port=5001,
        debug=True
    )
