"""
Pinterest Board Scraper + AI Vision + Zart Product Search
Complete workflow: Scrape → Analyze → Search Products → Scrape Product Details → Export
🎯 Optimized for general product affiliate marketing with full product details + reviews
"""

import httpx
import asyncio
import json
import re
import csv
from pathlib import Path
from typing import List, Dict, Optional, Tuple
from bs4 import BeautifulSoup
from urllib.parse import urlparse, quote_plus
from datetime import datetime
import warnings
warnings.filterwarnings('ignore')

class VisionAnalyzer:
    """Optimized Moondream2 Vision Model - General Product Analysis"""
    
    def __init__(self, max_memory_gb: float = 12.0):
        self.model = None
        self.processor = None
        self.device = None
        self.max_memory_gb = max_memory_gb
        self.model_loaded = False
        self._initialize_model()
    
    def _initialize_model(self):
        """Initialize Moondream2 with optimizations"""
        try:
            import torch
            from PIL import Image
            
            self.Image = Image
            self.torch = torch
            
            print(f"\n🚀 Initializing OPTIMIZED Moondream2...")
            print(f"   ⚡ Speed Mode: MAXIMUM")
            print(f"   🎯 Target VRAM: {self.max_memory_gb}GB")
            
            if torch.cuda.is_available():
                self.device = "cuda"
                gpu_name = torch.cuda.get_device_name(0)
                total_vram = torch.cuda.get_device_properties(0).total_memory / (1024**3)
                print(f"   ✓ GPU: {gpu_name} ({total_vram:.1f}GB VRAM)")
                torch.cuda.empty_cache()
            else:
                self.device = "cpu"
                print("   ⚠️  No GPU detected - using CPU (slower)")
            
            self._load_moondream_optimized()
            
            print("   ✓ Model loaded and optimized!")
            print("   ✓ GPU parallelization ready\n")
            
        except Exception as e:
            print(f"\n❌ Error loading model: {e}")
            raise
    
    def _load_moondream_optimized(self):
        """Load Moondream2 with maximum optimizations"""
        from transformers import AutoModelForCausalLM, AutoTokenizer
        
        print("   📥 Loading Moondream2 with optimizations...")
        
        if self.device == "cuda":
            max_memory = {0: f"{self.max_memory_gb}GB", "cpu": "2GB"}
            
            self.model = AutoModelForCausalLM.from_pretrained(
                "vikhyatk/moondream2",
                trust_remote_code=True,
                torch_dtype=self.torch.float16,
                device_map="auto",
                max_memory=max_memory,
                low_cpu_mem_usage=True
            )
            self.model.eval()
        else:
            self.model = AutoModelForCausalLM.from_pretrained(
                "vikhyatk/moondream2",
                trust_remote_code=True,
                device_map="cpu"
            )
            self.model.eval()
        
        self.processor = AutoTokenizer.from_pretrained("vikhyatk/moondream2")
        self.model_loaded = True
    
    def _preprocess_image(self, image_path: str, target_size: int = 640):
        """Preprocess image for faster inference"""
        from PIL import Image
        
        image = Image.open(image_path).convert('RGB')
        width, height = image.size
        
        if max(width, height) > target_size:
            if width > height:
                new_width = target_size
                new_height = int((target_size / width) * height)
            else:
                new_height = target_size
                new_width = int((target_size / height) * width)
            
            image = image.resize((new_width, new_height), Image.Resampling.LANCZOS)
        
        return image
    
    async def describe_image(self, image_path: str) -> Dict[str, str]:
        """ULTRA-FAST description with Moondream2"""
        import time
        
        start_time = time.time()
        
        try:
            image = self._preprocess_image(image_path, target_size=640)
            enc_image = self.model.encode_image(image)
            
            # General product analysis prompt
            prompt = "Describe this product: type, color, material, style, brand if visible."
            
            description = self.model.answer_question(
                enc_image, 
                prompt, 
                self.processor,
                max_new_tokens=50,
                num_beams=1,
                do_sample=False
            )
            
            keywords = self._extract_keywords_fast(description)
            total_time = time.time() - start_time
            
            return {
                "detailed_description": description.strip(),
                "keywords": keywords,
                "success": True,
                "total_time": round(total_time, 3)
            }
            
        except Exception as e:
            print(f"      ✗ Analysis error: {e}")
            return {
                "detailed_description": "Unable to analyze image",
                "keywords": "product, item",
                "success": False,
                "total_time": 0
            }
    
    async def describe_images_batch(self, image_paths: List[str], batch_size: int = 10) -> List[Dict[str, str]]:
        """Process multiple images with MAXIMUM GPU parallelization"""
        results = []
        
        for i in range(0, len(image_paths), batch_size):
            batch = image_paths[i:i + batch_size]
            batch_tasks = [self.describe_image(path) for path in batch]
            batch_results = await asyncio.gather(*batch_tasks)
            results.extend(batch_results)
            
            if i + batch_size < len(image_paths):
                await asyncio.sleep(0.05)
        
        return results
    
    def _extract_keywords_fast(self, text: str) -> str:
        """Fast keyword extraction for general products"""
        stop_words = {
            'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'this', 'that',
            'with', 'have', 'has', 'had', 'can', 'will', 'would', 'should',
            'for', 'from', 'about', 'into', 'through', 'during', 'before'
        }
        
        words = re.findall(r'\b[a-zA-Z]{3,}\b', text.lower())
        
        keywords = []
        seen = set()
        
        for word in words:
            if word not in stop_words and word not in seen and len(word) > 2:
                keywords.append(word)
                seen.add(word)
                if len(keywords) >= 10:
                    break
        
        return ', '.join(keywords)


class ZartProductSearch:
    """Search and scrape products from Zart website with full product details"""
    
    def __init__(self):
        self.base_url = "https://www.shopzart.com"
        self.search_url = f"{self.base_url}/search"
        self.headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.5",
            "Referer": self.base_url
        }
    
    def _create_smart_search_queries(self, keywords: str) -> List[str]:
        """
        Create smart keyword groupings for searching
        Strategy: Try full query, then important combinations
        """
        keyword_list = [k.strip() for k in keywords.split(',')]
        
        queries = []
        
        # Strategy 1: Full query (all keywords)
        if len(keyword_list) > 1:
            queries.append(' '.join(keyword_list[:5]))  # Max 5 keywords
        
        # Strategy 2: First 3 keywords (usually most important)
        if len(keyword_list) >= 3:
            queries.append(' '.join(keyword_list[:3]))
        
        # Strategy 3: First 2 keywords
        if len(keyword_list) >= 2:
            queries.append(' '.join(keyword_list[:2]))
        
        # Strategy 4: Just first keyword (broadest)
        if keyword_list:
            queries.append(keyword_list[0])
        
        # Remove duplicates while preserving order
        seen = set()
        unique_queries = []
        for q in queries:
            if q not in seen:
                seen.add(q)
                unique_queries.append(q)
        
        return unique_queries
    
    async def search_products(self, keywords: str, max_products: int = 3) -> List[Dict[str, str]]:
        """
        Search Zart for products matching keywords
        Returns top 3 products with URLs - then fetch full details separately
        """
        print(f"      🔍 Searching Zart for: {keywords[:50]}...")
        
        # Create smart search queries
        search_queries = self._create_smart_search_queries(keywords)
        
        all_products = []
        
        # Try each search query until we get results
        for query_idx, query in enumerate(search_queries):
            try:
                # Build search URL (matching Zart's format)
                encoded_query = quote_plus(query)
                search_url = f"{self.search_url}?type=product&options%5Bprefix%5D=last&q={encoded_query}"
                
                print(f"         Trying query {query_idx + 1}/{len(search_queries)}: '{query}'")
                
                async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
                    response = await client.get(search_url, headers=self.headers)
                    
                    if response.status_code == 200:
                        soup = BeautifulSoup(response.text, 'html.parser')
                        
                        # Parse products from search results
                        products = self._parse_search_results(soup, query, keywords)
                        
                        if products:
                            print(f"         ✓ Found {len(products)} products")
                            all_products.extend(products)
                            
                            # If we have enough products, stop searching
                            if len(all_products) >= max_products:
                                break
                        else:
                            print(f"         ⚠️ No products found")
                    else:
                        print(f"         ✗ Search failed (status {response.status_code})")
                
                # Delay between searches
                await asyncio.sleep(1.5)
                
            except Exception as e:
                print(f"         ✗ Search error: {str(e)[:50]}")
                continue
        
        # Rank and return top products
        if all_products:
            ranked_products = self._rank_products(all_products, keywords)
            top_products = ranked_products[:max_products]
            
            # Now fetch full details for each product
            print(f"      📦 Fetching full details for {len(top_products)} products...")
            detailed_products = await self._fetch_product_details_batch(top_products)
            
            return detailed_products
        else:
            print(f"      ❌ No products found after all strategies")
            return []
    
    def _parse_search_results(self, soup: BeautifulSoup, query: str, original_keywords: str) -> List[Dict[str, str]]:
        """Parse product information from Zart search results page"""
        products = []
        
        # Zart uses product cards/grids - try multiple selectors
        product_containers = []
        
        # Try common Shopify product selectors
        selectors = [
            'div.product-item',
            'div.grid-product',
            'div.product-card',
            'div[class*="product"]',
            'article.product',
            'li.product',
            'div.yv-product'
        ]
        
        for selector in selectors:
            containers = soup.select(selector)
            if containers:
                product_containers = containers
                print(f"         Found products using selector: {selector}")
                break
        
        # Fallback: Find all links with /products/ in URL
        if not product_containers:
            print(f"         Using fallback: searching for product links")
            product_links = soup.find_all('a', href=re.compile(r'/products/[^"\'#\?]+'))
            product_containers = product_links
        
        print(f"         Found {len(product_containers)} product containers")
        
        seen_urls = set()
        
        for idx, container in enumerate(product_containers):
            try:
                # Extract product URL
                product_link = container.find('a', href=re.compile(r'/products/')) if container.name != 'a' else container
                if not product_link:
                    continue
                
                product_url = product_link.get('href', '')
                
                # Skip if invalid or already seen
                if not product_url or product_url in seen_urls:
                    continue
                
                # Make URL absolute
                if product_url.startswith('/'):
                    product_url = f"{self.base_url}{product_url}"
                elif not product_url.startswith('http'):
                    continue
                
                # Clean URL
                product_url = product_url.split('?')[0].split('#')[0]
                
                if product_url in seen_urls:
                    continue
                
                seen_urls.add(product_url)
                
                # Extract product name from search results (IMPROVED)
                product_name = self._extract_product_name_from_search(container, product_url)
                
                # Calculate match score using the actual product name
                match_score = self._calculate_match_score(product_name, original_keywords)
                
                products.append({
                    'product_url': product_url,
                    'product_name': product_name,
                    'search_query': query,
                    'match_score': match_score,
                    'position': idx + 1
                })
                
                # Limit to 15 products per search
                if len(products) >= 15:
                    break
            
            except Exception as e:
                continue
        
        return products
    
    def _extract_product_name_from_search(self, container, product_url: str) -> str:
        """Extract actual product name from search result container (IMPROVED)"""
        
        # Method 1: Look for product title in common Shopify classes
        title_selectors = [
            'h2.product-title',
            'h3.product-title',
            'h2[class*="product"]',
            'h3[class*="product"]',
            '[class*="product-title"]',
            '[class*="product-name"]',
            'h2',
            'h3',
            'h4'
        ]
        
        for selector in title_selectors:
            title_elem = container.select_one(selector)
            if title_elem:
                text = title_elem.get_text(strip=True)
                # Validate it's an actual product name (not "Sale", "New", etc.)
                if text and len(text) > 3 and not text.lower() in ['sale', 'new', 'hot', 'view', 'buy']:
                    return text
        
        # Method 2: Look in link text (but only if it seems like a title)
        main_link = container.find('a', href=re.compile(r'/products/'))
        if main_link:
            # Check if link has a title attribute
            title_attr = main_link.get('title', '')
            if title_attr and len(title_attr) > 3:
                return title_attr
            
            # Check link text
            link_text = main_link.get_text(strip=True)
            if link_text and len(link_text) > 3 and len(link_text) < 100:
                # Filter out common button texts
                if not link_text.lower() in ['view', 'details', 'buy', 'add', 'shop now', 'learn more']:
                    return link_text
        
        # Method 3: Check for data attributes
        data_title = container.get('data-product-title') or container.get('data-title')
        if data_title:
            return data_title
        
        # Method 4: Extract from URL slug as last resort
        if '/products/' in product_url:
            slug = product_url.split('/products/')[-1].split('/')[0]
            # Clean and format slug
            name = slug.replace('-', ' ').replace('_', ' ')
            # Capitalize words properly
            name = ' '.join(word.capitalize() for word in name.split())
            return name
        
        return "Zart Product"
    
    async def _fetch_product_details_batch(self, products: List[Dict]) -> List[Dict]:
        """Fetch full product details (description + reviews) for all products"""
        tasks = [self._fetch_single_product_details(product) for product in products]
        detailed_products = await asyncio.gather(*tasks)
        return detailed_products
    
    async def _fetch_single_product_details(self, product: Dict) -> Dict:
        """Fetch full details for a single product from its product page"""
        try:
            product_url = product['product_url']
            
            print(f"         📄 Fetching: {product['product_name'][:40]}...")
            
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                response = await client.get(product_url, headers=self.headers)
                
                if response.status_code == 200:
                    soup = BeautifulSoup(response.text, 'html.parser')
                    
                    # Extract price from product page
                    price = self._extract_price_from_page(soup)
                    
                    # Extract description
                    description = self._extract_description_from_page(soup)
                    
                    # Extract reviews
                    reviews = self._extract_reviews(soup)
                    
                    # Update product dict
                    product['product_price'] = price
                    product['product_description'] = description
                    product['review_1_text'] = reviews[0]['text'] if len(reviews) > 0 else "No review"
                    product['review_1_author'] = reviews[0]['author'] if len(reviews) > 0 else ""
                    product['review_1_rating'] = reviews[0]['rating'] if len(reviews) > 0 else ""
                    product['review_2_text'] = reviews[1]['text'] if len(reviews) > 1 else "No review"
                    product['review_2_author'] = reviews[1]['author'] if len(reviews) > 1 else ""
                    product['review_2_rating'] = reviews[1]['rating'] if len(reviews) > 1 else ""
                    product['review_3_text'] = reviews[2]['text'] if len(reviews) > 2 else "No review"
                    product['review_3_author'] = reviews[2]['author'] if len(reviews) > 2 else ""
                    product['review_3_rating'] = reviews[2]['rating'] if len(reviews) > 2 else ""
                    
                    print(f"            ✓ Got details + {len(reviews)} reviews")
                    
                    # Small delay to be respectful
                    await asyncio.sleep(0.8)
                    
                    return product
                else:
                    print(f"            ✗ Failed to fetch (status {response.status_code})")
                    # Return product with no details
                    product['product_price'] = "N/A"
                    product['product_description'] = ""
                    product['review_1_text'] = "No review"
                    product['review_1_author'] = ""
                    product['review_1_rating'] = ""
                    product['review_2_text'] = "No review"
                    product['review_2_author'] = ""
                    product['review_2_rating'] = ""
                    product['review_3_text'] = "No review"
                    product['review_3_author'] = ""
                    product['review_3_rating'] = ""
                    return product
        
        except Exception as e:
            print(f"            ✗ Error: {str(e)[:50]}")
            product['product_price'] = "N/A"
            product['product_description'] = ""
            product['review_1_text'] = "No review"
            product['review_1_author'] = ""
            product['review_1_rating'] = ""
            product['review_2_text'] = "No review"
            product['review_2_author'] = ""
            product['review_2_rating'] = ""
            product['review_3_text'] = "No review"
            product['review_3_author'] = ""
            product['review_3_rating'] = ""
            return product
    
    def _extract_price_from_page(self, soup: BeautifulSoup) -> str:
        """Extract price from product page"""
        price_selectors = [
            'span.price',
            '[class*="product-price"]',
            'span[class*="price"]',
            'div[class*="price"]',
            '[data-product-price]'
        ]
        
        for selector in price_selectors:
            price_elem = soup.select_one(selector)
            if price_elem:
                price_text = price_elem.get_text(strip=True)
                # Extract price with regex
                price_match = re.search(r'\$[\d,]+\.?\d*', price_text)
                if price_match:
                    return price_match.group(0)
        
        return "N/A"
    
    def _extract_description_from_page(self, soup: BeautifulSoup) -> str:
        """Extract full product description from product page"""
        
        # Multiple strategies to find description
        desc_selectors = [
            'div[class*="product-description"]',
            'div[class*="description"]',
            'div.rte',
            'div[class*="product-detail"]',
            '[class*="rich-editor"]',
            '[class*="product-feature"]',
            'div[itemprop="description"]'
        ]
        
        for selector in desc_selectors:
            desc_elem = soup.select_one(selector)
            if desc_elem:
                # Get text and clean it
                text = desc_elem.get_text(strip=True, separator=' ')
                # Remove extra whitespace
                text = re.sub(r'\s+', ' ', text)
                if text and len(text) > 20:
                    return text[:500]  # Limit to 500 chars
        
        return ""
    
    def _extract_reviews(self, soup: BeautifulSoup) -> List[Dict[str, str]]:
        """Extract top 3 customer reviews from product page"""
        reviews = []
        
        # Look for review containers (based on your screenshot showing jdgm classes)
        review_selectors = [
            'div.jdgm-rev',
            'div[class*="review-item"]',
            'div[class*="review"]',
            '[class*="jdgm-rev"]',
            'div.review',
            'article.review'
        ]
        
        review_containers = []
        for selector in review_selectors:
            containers = soup.select(selector)
            if containers:
                review_containers = containers
                break
        
        # If no reviews found, check if "Be the first to write a review" exists
        no_reviews = soup.find(string=re.compile(r'be the first to write a review', re.I))
        if no_reviews or not review_containers:
            return reviews  # Return empty list
        
        # Extract up to 3 reviews
        for container in review_containers[:3]:
            try:
                # Extract review text
                review_text = ""
                text_selectors = [
                    'div.jdgm-rev__body',
                    'div[class*="review-body"]',
                    'div[class*="review-text"]',
                    'p[class*="review"]',
                    'div[class*="comment"]'
                ]
                
                for sel in text_selectors:
                    text_elem = container.select_one(sel)
                    if text_elem:
                        review_text = text_elem.get_text(strip=True)
                        break
                
                # Extract author name
                author_name = ""
                author_selectors = [
                    'span.jdgm-rev__author',
                    '[class*="review-author"]',
                    '[class*="reviewer"]',
                    'span[class*="author"]'
                ]
                
                for sel in author_selectors:
                    author_elem = container.select_one(sel)
                    if author_elem:
                        author_name = author_elem.get_text(strip=True)
                        break
                
                # Extract rating (stars)
                rating = ""
                rating_selectors = [
                    'span[class*="jdgm-rev__rating"]',
                    '[data-score]',
                    '[class*="star"]',
                    '[class*="rating"]'
                ]
                
                for sel in rating_selectors:
                    rating_elem = container.select_one(sel)
                    if rating_elem:
                        # Try to extract rating from data attribute
                        rating_value = rating_elem.get('data-score', '')
                        if not rating_value:
                            # Try to count stars or extract from text
                            rating_text = rating_elem.get_text(strip=True)
                            rating_match = re.search(r'(\d+(?:\.\d+)?)\s*(?:out of|/)\s*5', rating_text)
                            if rating_match:
                                rating_value = rating_match.group(1)
                            else:
                                # Count star symbols
                                stars = rating_text.count('★') or rating_text.count('⭐')
                                if stars > 0:
                                    rating_value = str(stars)
                        
                        if rating_value:
                            rating = f"{rating_value}/5"
                            break
                
                # Only add review if we got at least the text
                if review_text:
                    reviews.append({
                        'text': review_text[:300],  # Limit length
                        'author': author_name or "Anonymous",
                        'rating': rating or "N/A"
                    })
            
            except Exception as e:
                continue
        
        return reviews
    
    def _calculate_match_score(self, product_name: str, keywords: str) -> float:
        """Calculate relevance score based on keyword matches"""
        product_words = set(re.findall(r'\b[a-zA-Z]{3,}\b', product_name.lower()))
        keyword_words = set(re.findall(r'\b[a-zA-Z]{3,}\b', keywords.lower()))
        
        if not keyword_words:
            return 0.0
        
        # Count matches
        matches = len(product_words.intersection(keyword_words))
        
        # Calculate score (0-100)
        score = (matches / len(keyword_words)) * 100
        
        return round(score, 2)
    
    def _rank_products(self, products: List[Dict], keywords: str) -> List[Dict]:
        """Rank products by combination of match score and position"""
        for product in products:
            # Position score: first result = 100, decreases by 10 per position
            position_score = max(0, 100 - (product['position'] * 10))
            
            # Combined score
            combined_score = (product['match_score'] * 0.7) + (position_score * 0.3)
            product['final_score'] = round(combined_score, 2)
        
        # Sort by final score (descending)
        ranked = sorted(products, key=lambda x: x['final_score'], reverse=True)
        
        return ranked


class PinterestScraper:
    def __init__(self, output_dir: str = "./pinterest_downloads"):
        self.output_dir = Path(output_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.vision_analyzer = None
        self.product_searcher = ZartProductSearch()
        self.results = []
    
    def extract_board_id(self, url: str) -> Optional[Dict[str, str]]:
        """Extract board info from URL"""
        try:
            print(f"📋 Parsing URL: {url}")
            
            if "pin.it" in url:
                print("⚠️  Short URL detected. Please use the full Pinterest URL.")
                return None
            
            parsed = urlparse(url)
            path_parts = [p for p in parsed.path.split('/') if p]
            
            if len(path_parts) >= 2:
                username = path_parts[0]
                board_name = path_parts[1]
                
                result = {
                    "username": username,
                    "board_name": board_name,
                    "board_id": f"{username}/{board_name}"
                }
                
                print(f"✓ Board ID: {result['board_id']}")
                return result
            
            return None
        except Exception as e:
            print(f"✗ Error: {e}")
            return None
    
    async def scrape_board_images(self, board_url: str) -> Dict:
        """Scrape images from Pinterest board"""
        print(f"\n🔍 Starting to scrape board...")
        
        try:
            board_info = self.extract_board_id(board_url)
            if not board_info:
                return {"success": False, "error": "Invalid Pinterest board URL"}
            
            async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
                headers = {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
                }
                
                print(f"📥 Fetching board page...")
                response = await client.get(board_url, headers=headers)
                
                if response.status_code != 200:
                    return {"success": False, "error": f"Status {response.status_code}"}
                
                print(f"✓ Page fetched ({len(response.text)} bytes)")
                
                soup = BeautifulSoup(response.text, 'html.parser')
                image_urls = []
                
                for img in soup.find_all('img'):
                    src = img.get('src') or img.get('data-src')
                    if src and 'pinimg.com' in src:
                        src = src.replace('/236x/', '/originals/').replace('/474x/', '/originals/')
                        if src.startswith('http') and src not in image_urls:
                            image_urls.append(src)
                
                print(f"✓ Found {len(image_urls)} images")
                
                return {
                    "success": True,
                    "board_id": board_info["board_id"],
                    "board_name": board_info["board_name"],
                    "username": board_info["username"],
                    "image_urls": image_urls[:50],
                    "total_count": len(image_urls)
                }
        
        except Exception as e:
            return {"success": False, "error": str(e)}
    
    async def download_image(self, image_url: str, board_name: str, image_index: int) -> Optional[str]:
        """Download single image"""
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                response = await client.get(image_url, headers={"Referer": "https://www.pinterest.com/"})
                
                if response.status_code == 200:
                    board_folder = self.output_dir / board_name.replace('/', '_')
                    board_folder.mkdir(parents=True, exist_ok=True)
                    
                    extension = image_url.split('.')[-1].split('?')[0]
                    if extension not in ['jpg', 'jpeg', 'png', 'webp']:
                        extension = 'jpg'
                    
                    filepath = board_folder / f"image_{image_index:03d}.{extension}"
                    
                    with open(filepath, 'wb') as f:
                        f.write(response.content)
                    
                    print(f"   ✓ Downloaded: {filepath.name} ({len(response.content)/1024:.1f} KB)")
                    return str(filepath)
            
            return None
        except Exception as e:
            print(f"   ✗ Error: {e}")
            return None
    
    async def download_all_images(self, image_urls: List[str], board_name: str) -> List[str]:
        """Download all images concurrently"""
        print(f"\n📥 Downloading {len(image_urls)} images...")
        
        tasks = [self.download_image(url, board_name, idx) for idx, url in enumerate(image_urls)]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        
        paths = [p for p in results if isinstance(p, str)]
        print(f"✓ Downloaded: {len(paths)}/{len(image_urls)}")
        return paths
    
    async def analyze_and_search_products(self, image_paths: List[str], max_memory_gb: float) -> List[Dict]:
        """
        Complete workflow: AI analysis + Product search + Full details
        """
        print(f"\n{'='*60}")
        print(f"🤖 AI VISION ANALYSIS + PRODUCT SEARCH + DETAILS")
        print(f"{'='*60}")
        
        # Initialize model
        if self.vision_analyzer is None:
            self.vision_analyzer = VisionAnalyzer(max_memory_gb=max_memory_gb)
        
        # Step 1: AI Vision Analysis
        print(f"\n📊 Step 1: Analyzing {len(image_paths)} images with AI...")
        analyses = await self.vision_analyzer.describe_images_batch(image_paths, batch_size=10)
        
        print(f"✓ AI Analysis complete!")
        
        # Step 2: Product Search for each image (now with full details)
        print(f"\n🛒 Step 2: Searching Zart products + fetching details...")
        
        results = []
        
        for idx, (image_path, analysis) in enumerate(zip(image_paths, analyses), 1):
            print(f"\n   [{idx}/{len(image_paths)}] {Path(image_path).name}")
            print(f"      📝 AI Description: {analysis.get('detailed_description', '')[:60]}...")
            print(f"      🏷️  Keywords: {analysis.get('keywords', '')}")
            
            # Search products (now returns full details)
            products = []
            if analysis.get('success'):
                keywords = analysis.get('keywords', '')
                products = await self.product_searcher.search_products(keywords, max_products=3)
                
                if products:
                    print(f"      ✓ Found {len(products)} matching products with full details")
                else:
                    print(f"      ⚠️ No products found")
            
            # Format result with all new fields
            result = {
                "image_index": idx,
                "image_filename": Path(image_path).name,
                "image_path": image_path,
                "ai_description": analysis.get("detailed_description", ""),
                "keywords": analysis.get("keywords", ""),
                "analysis_success": analysis.get("success", False),
                
                # Product 1 - Full Details
                "product_1_url": products[0]['product_url'] if len(products) > 0 else "",
                "product_1_name": products[0]['product_name'] if len(products) > 0 else "",
                "product_1_price": products[0].get('product_price', 'N/A') if len(products) > 0 else "",
                "product_1_description": products[0].get('product_description', '') if len(products) > 0 else "",
                "product_1_score": products[0]['final_score'] if len(products) > 0 else 0,
                "product_1_review_1_text": products[0].get('review_1_text', 'No review') if len(products) > 0 else "",
                "product_1_review_1_author": products[0].get('review_1_author', '') if len(products) > 0 else "",
                "product_1_review_1_rating": products[0].get('review_1_rating', '') if len(products) > 0 else "",
                "product_1_review_2_text": products[0].get('review_2_text', 'No review') if len(products) > 0 else "",
                "product_1_review_2_author": products[0].get('review_2_author', '') if len(products) > 0 else "",
                "product_1_review_2_rating": products[0].get('review_2_rating', '') if len(products) > 0 else "",
                "product_1_review_3_text": products[0].get('review_3_text', 'No review') if len(products) > 0 else "",
                "product_1_review_3_author": products[0].get('review_3_author', '') if len(products) > 0 else "",
                "product_1_review_3_rating": products[0].get('review_3_rating', '') if len(products) > 0 else "",
                
                # Product 2 - Full Details
                "product_2_url": products[1]['product_url'] if len(products) > 1 else "",
                "product_2_name": products[1]['product_name'] if len(products) > 1 else "",
                "product_2_price": products[1].get('product_price', 'N/A') if len(products) > 1 else "",
                "product_2_description": products[1].get('product_description', '') if len(products) > 1 else "",
                "product_2_score": products[1]['final_score'] if len(products) > 1 else 0,
                "product_2_review_1_text": products[1].get('review_1_text', 'No review') if len(products) > 1 else "",
                "product_2_review_1_author": products[1].get('review_1_author', '') if len(products) > 1 else "",
                "product_2_review_1_rating": products[1].get('review_1_rating', '') if len(products) > 1 else "",
                "product_2_review_2_text": products[1].get('review_2_text', 'No review') if len(products) > 1 else "",
                "product_2_review_2_author": products[1].get('review_2_author', '') if len(products) > 1 else "",
                "product_2_review_2_rating": products[1].get('review_2_rating', '') if len(products) > 1 else "",
                "product_2_review_3_text": products[1].get('review_3_text', 'No review') if len(products) > 1 else "",
                "product_2_review_3_author": products[1].get('review_3_author', '') if len(products) > 1 else "",
                "product_2_review_3_rating": products[1].get('review_3_rating', '') if len(products) > 1 else "",
                
                # Product 3 - Full Details
                "product_3_url": products[2]['product_url'] if len(products) > 2 else "",
                "product_3_name": products[2]['product_name'] if len(products) > 2 else "",
                "product_3_price": products[2].get('product_price', 'N/A') if len(products) > 2 else "",
                "product_3_description": products[2].get('product_description', '') if len(products) > 2 else "",
                "product_3_score": products[2]['final_score'] if len(products) > 2 else 0,
                "product_3_review_1_text": products[2].get('review_1_text', 'No review') if len(products) > 2 else "",
                "product_3_review_1_author": products[2].get('review_1_author', '') if len(products) > 2 else "",
                "product_3_review_1_rating": products[2].get('review_1_rating', '') if len(products) > 2 else "",
                "product_3_review_2_text": products[2].get('review_2_text', 'No review') if len(products) > 2 else "",
                "product_3_review_2_author": products[2].get('review_2_author', '') if len(products) > 2 else "",
                "product_3_review_2_rating": products[2].get('review_2_rating', '') if len(products) > 2 else "",
                "product_3_review_3_text": products[2].get('review_3_text', 'No review') if len(products) > 2 else "",
                "product_3_review_3_author": products[2].get('review_3_author', '') if len(products) > 2 else "",
                "product_3_review_3_rating": products[2].get('review_3_rating', '') if len(products) > 2 else "",
                
                "total_products_found": len(products),
                "analyzed_at": datetime.now().isoformat()
            }
            
            results.append(result)
        
        print(f"\n{'='*60}")
        print(f"✅ Complete! Analyzed {len(results)} images with full product details")
        print(f"{'='*60}")
        
        return results
    
    def save_to_csv(self, results: List[Dict], board_name: str):
        """Save results to CSV"""
        csv_path = self.output_dir / f"{board_name.replace('/', '_')}_zart_products_detailed.csv"
        
        print(f"\n💾 Saving results to CSV: {csv_path}")
        
        with open(csv_path, 'w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(f, fieldnames=results[0].keys())
            writer.writeheader()
            writer.writerows(results)
        
        print(f"✓ CSV saved successfully!")
        return csv_path
    
    async def process_board(self, board_url: str, max_memory_gb: float = 12.0) -> Dict:
        """Complete workflow with product search and full details"""
        import time
        
        workflow_start = time.time()
        
        print(f"\n{'='*60}")
        print(f"🚀 Pinterest → AI → Zart Products (FULL DETAILS) Pipeline")
        print(f"{'='*60}")
        
        # Scrape board
        result = await self.scrape_board_images(board_url)
        if not result["success"]:
            return result
        
        # Download images
        downloaded_paths = await self.download_all_images(result["image_urls"], result["board_name"])
        
        if downloaded_paths:
            # Analyze and search products with full details
            analysis_results = await self.analyze_and_search_products(downloaded_paths, max_memory_gb)
            
            # Save to CSV
            csv_path = self.save_to_csv(analysis_results, result["board_name"])
            
            total_time = time.time() - workflow_start
            
            result["analysis_results"] = analysis_results
            result["csv_path"] = str(csv_path)
            result["total_time"] = round(total_time, 2)
            
            # Summary statistics
            total_products_found = sum(r['total_products_found'] for r in analysis_results)
            images_with_products = sum(1 for r in analysis_results if r['total_products_found'] > 0)
            
            print(f"\n{'='*60}")
            print(f"📊 FINAL SUMMARY")
            print(f"{'='*60}")
            print(f"   Total Time: {total_time:.2f}s")
            print(f"   Images Processed: {len(analysis_results)}")
            print(f"   Images with Products: {images_with_products}/{len(analysis_results)}")
            print(f"   Total Products Found: {total_products_found}")
            print(f"   Average Products per Image: {total_products_found/len(analysis_results):.1f}")
            print(f"   CSV Report: {csv_path}")
            print(f"{'='*60}\n")
        
        return result


async def main():
    """Main function"""
    print("""
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   Pinterest → AI Vision → Zart Product Search            ║
║   🛍️  General Product Affiliate Marketing Pipeline       ║
║   ⚡ 12GB VRAM - 10 images at once                        ║
║   📦 FULL DETAILS: Name, Price, Description, Reviews     ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
    """)
    
    max_memory_gb = 12.0
    
    print(f"⚙️  Configuration:")
    print(f"   Model: Moondream2 (optimized for general products)")
    print(f"   VRAM: {max_memory_gb}GB")
    print(f"   Batch Size: 10 images")
    print(f"   Product Search: shopzart.com")
    print(f"   Search Strategy: Smart keyword grouping")
    print(f"   Products per Image: Top 3")
    print(f"   Details per Product: URL, Name, Price, Description, Top 3 Reviews")
    
    scraper = PinterestScraper()
    
    print("\n" + "="*60)
    board_url = input("Enter Pinterest board URL: ").strip()
    
    if not board_url:
        board_url = "https://www.pinterest.com/rafsan0146/zart/"
        print(f"Using default: {board_url}")
    
    # Process board
    result = await scraper.process_board(board_url, max_memory_gb)
    
    print("\n✨ Pipeline complete! Check your CSV file for all product details + reviews.\n")


if __name__ == "__main__":
    asyncio.run(main())